"""Fine-tune a local multilingual Whisper model. Default is a read-only audit."""
import argparse
from collections import Counter
from dataclasses import dataclass
import hashlib
import json
import math
import os
from pathlib import Path, PureWindowsPath
import random
import unicodedata
import wave

RATE = 16000
SPLITS = ('train', 'dev', 'test')
LANGS = ('he', 'yi', 'mixed')


@dataclass(frozen=True)
class Clip:
    line: int
    path: Path
    digest: str
    text: str
    lang: str
    prompt: str
    split: str
    frames: int


def read_pcm(path):
    try:
        with wave.open(str(path), 'rb') as wav:
            count = wav.getnframes()
            if (wav.getnchannels(), wav.getsampwidth(), wav.getframerate(),
                    wav.getcomptype()) != (1, 2, RATE, 'NONE') or not 0 < count <= 30 * RATE:
                raise ValueError('expected 0 < duration <= 30 s, PCM16 mono 16 kHz')
            pcm = wav.readframes(count)
            if len(pcm) != count * 2 or not pcm.strip(b'\0'):
                raise ValueError('truncated or silent WAV')
            return pcm
    except (wave.Error, EOFError, OSError) as exc:
        raise ValueError('missing or unreadable WAV') from exc


def clean(text):
    return ' '.join(unicodedata.normalize('NFC', text).split())


def audit(manifest, mixed_prompt=None, disjoint_speakers=False):
    root = manifest.resolve(strict=True).parent
    rows = {s: [] for s in SPLITS}
    groups, speakers, hashes, ids = {}, {}, set(), set()
    fingerprint = hashlib.sha256()
    with manifest.open(encoding='utf-8-sig') as source:
        for line, raw in enumerate(source, 1):
            if not raw.strip():
                continue
            try:
                data = json.loads(raw)
                fields = ('audio', 'text', 'id', 'group', 'speaker', 'lang', 'split')
                if not isinstance(data, dict) or not all(
                        isinstance(data.get(f), str) and data[f].strip() for f in fields):
                    raise ValueError('missing or empty string field')
                split, lang = data['split'], data['lang']
                if split not in SPLITS or lang not in LANGS:
                    raise ValueError('unknown split or language')
                if data.get('verified') is not True:
                    raise ValueError('verified must be true')
                if split == 'train' and data.get('trainingAllowed') is not True:
                    raise ValueError('trainingAllowed must be true for training')
                prompt = mixed_prompt if lang == 'mixed' else lang
                if prompt not in ('he', 'yi'):
                    raise ValueError('mixed requires --mixed-prompt he or yi')
                text = clean(data['text'])
                if '<|' in text:
                    raise ValueError('special tokens are forbidden')
                key, group, speaker = (clean(data[k]).casefold() for k in ('id', 'group', 'speaker'))
                if key in ids:
                    raise ValueError('duplicate id')
                ids.add(key)
                if groups.setdefault(group, split) != split:
                    raise ValueError('session crosses splits')
                speakers.setdefault(speaker, set()).add(split)
                rel = data['audio']
                if (PureWindowsPath(rel).anchor or '..' in PureWindowsPath(rel).parts
                        or Path(rel).suffix.lower() != '.wav'):
                    raise ValueError('expected relative WAV path')
                path = (root / rel).resolve()
                if not path.is_relative_to(root) or not path.is_file():
                    raise ValueError('WAV outside manifest directory or missing')
                pcm = read_pcm(path)
                digest = hashlib.sha256(pcm).hexdigest()
                if digest in hashes:
                    raise ValueError('duplicate PCM audio')
                hashes.add(digest)
                rows[split].append(Clip(line, path, digest, text, lang, prompt, split, len(pcm) // 2))
                fingerprint.update(json.dumps([data, digest, prompt], sort_keys=True).encode())
            except ValueError as exc:
                raise ValueError(f'line {line}: {exc}') from None
    overlap = sum(len(v) > 1 for v in speakers.values())
    if disjoint_speakers and overlap:
        raise ValueError('speaker crosses splits')
    summary = {'corpus_sha256': fingerprint.hexdigest(), 'speaker_overlaps': overlap,
               'mixed_prompt': mixed_prompt, 'splits': {}}
    for split, clips in rows.items():
        summary['splits'][split] = {
            'count': len(clips), 'hours': round(sum(c.frames for c in clips) / RATE / 3600, 6),
            'sessions': sum(s == split for s in groups.values()),
            'languages': dict(Counter(c.lang for c in clips))}
    return rows, summary


def edits(a, b):
    previous = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        current = [i]
        for j, y in enumerate(b, 1):
            current.append(min(current[-1] + 1, previous[j] + 1, previous[j-1] + (x != y)))
        previous = current
    return previous[-1]


def metrics(examples):
    totals = {}
    for lang, reference, hypothesis in examples:
        ref, hyp = clean(reference), clean(hypothesis)
        errors = Counter(utterances=1, words=len(ref.split()), chars=len(ref),
                         word_errors=edits(ref.split(), hyp.split()), char_errors=edits(ref, hyp))
        for key in ('all', lang):
            totals.setdefault(key, Counter()).update(errors)
    for item in totals.values():
        item.update(wer=item['word_errors'] / item['words'], cer=item['char_errors'] / item['chars'])
    return totals


def private_location(output):
    if output.is_symlink():
        raise ValueError('output cannot be a symlink')
    output = output.resolve()
    if output.is_relative_to(Path(__file__).resolve().parent) or any(
            (p / '.git').exists() for p in (output, *output.parents)):
        raise ValueError('store private weights outside the project and Git')
    return output


def save_report(folder, name, report):
    tmp = folder / (name + '.partial')
    with tmp.open('x', encoding='utf-8') as file:
        json.dump(report, file, indent=2, allow_nan=False)
    tmp.replace(folder / name)


def model_digest(folder):
    """Pin the local weights, decoder settings, tokenizer and feature extractor."""
    digest = hashlib.sha256()
    for path in sorted(folder.iterdir()):
        if path.suffix not in ('.safetensors', '.json', '.txt') or path.name == 'metrics.json':
            continue
        if not path.is_file():
            continue
        digest.update(json.dumps([path.name, path.stat().st_size]).encode())
        with path.open('rb') as f:
            for block in iter(lambda: f.read(2**20), b''):
                digest.update(block)
    return digest.hexdigest()


class LocalWhisper:
    def __init__(self, folder, device, seed):
        if not folder.is_dir():
            raise ValueError('local model directory required')
        os.environ.update(HF_HUB_OFFLINE='1', TRANSFORMERS_OFFLINE='1',
                          HF_HUB_DISABLE_TELEMETRY='1', HF_HUB_DISABLE_IMPLICIT_TOKEN='1')
        import torch
        from transformers import WhisperForConditionalGeneration, WhisperProcessor
        torch.manual_seed(seed)
        self.torch = torch
        self.device = device
        self.proc = WhisperProcessor.from_pretrained(str(folder.resolve()), local_files_only=True)
        self.model = WhisperForConditionalGeneration.from_pretrained(
            str(folder.resolve()), local_files_only=True, use_safetensors=True).to(device)
        cfg = self.model.config
        gen = self.model.generation_config
        cfg.forced_decoder_ids = gen.forced_decoder_ids = None
        if not (getattr(gen, 'is_multilingual', False) and getattr(gen, 'lang_to_id', None)
                and getattr(gen, 'task_to_id', {}).get('transcribe') is not None
                and getattr(gen, 'no_timestamps_token_id', None) is not None):
            raise ValueError('a multilingual Whisper generation_config.json is required')
        if (self.proc.feature_extractor.sampling_rate != RATE or
                self.proc.feature_extractor.feature_size != cfg.num_mel_bins):
            raise ValueError('incompatible Whisper feature extractor')
        self.prompts = {}
        for code in ('he', 'yi'):
            tokens = ['<|startoftranscript|>', f'<|{code}|>', '<|transcribe|>', '<|notimestamps|>']
            ids = self.proc.tokenizer.convert_tokens_to_ids(tokens)
            if ids != [cfg.decoder_start_token_id, gen.lang_to_id.get(tokens[1]),
                       gen.task_to_id['transcribe'], gen.no_timestamps_token_id]:
                raise ValueError('tokenizer and generation_config do not match')
            self.prompts[code] = ids

    def target(self, clip):
        body = self.proc.tokenizer.encode(clip.text, add_special_tokens=False)
        inputs = self.prompts[clip.prompt] + body
        if not body or len(inputs) > self.model.config.max_target_positions:
            raise ValueError(f'line {clip.line}: invalid token length, split and verify this clip')
        # Teacher forcing: predict the transcript and EOS, never the prompt or padding.
        return inputs, [-100] * 3 + body + [self.proc.tokenizer.eos_token_id]

    def features(self, clips):
        import numpy as np
        signals = []
        for clip in clips:
            if clip.frames > self.proc.feature_extractor.n_samples:
                raise ValueError(f'line {clip.line}: longer than the model window')
            pcm = read_pcm(clip.path)
            if hashlib.sha256(pcm).hexdigest() != clip.digest:
                raise ValueError(f'line {clip.line}: audio changed after audit')
            signals.append(np.frombuffer(pcm, dtype='<i2').astype(np.float32) / 32768.0)
        features = self.proc.feature_extractor(signals, sampling_rate=RATE, return_tensors='pt',
                                               return_attention_mask=True, truncation=False)
        return features.to(self.device)

    def step(self, clips, optimizer):
        if any(c.split != 'train' for c in clips):
            raise ValueError('non-training clip in batch')
        torch = self.torch
        inputs, labels = zip(*(self.target(c) for c in clips))
        width = max(map(len, inputs))

        def padded(rows, pad):
            return torch.tensor([row + [pad] * (width - len(row)) for row in rows], device=self.device)

        optimizer.zero_grad(set_to_none=True)
        loss = self.model(**self.features(clips),
                          decoder_input_ids=padded(inputs, self.model.config.pad_token_id),
                          labels=padded(labels, -100), use_cache=False).loss
        if not torch.isfinite(loss):
            raise ValueError('nonfinite loss')
        loss.backward()
        torch.nn.utils.clip_grad_norm_(self.model.parameters(), 1.0, error_if_nonfinite=True)
        optimizer.step()
        return loss.item()

    def evaluate(self, clips):
        self.model.eval()

        def predictions():
            for clip in clips:
                out = self.model.generate(**self.features([clip]), language=clip.prompt,
                                          task='transcribe', return_timestamps=False,
                                          num_beams=1, do_sample=False,
                                          max_new_tokens=self.model.config.max_target_positions - 4)
                yield clip.lang, clip.text, self.proc.tokenizer.decode(out[0], skip_special_tokens=True)
        with self.torch.inference_mode():
            return metrics(predictions())


def report(data):
    print(json.dumps(data, allow_nan=False), flush=True)


def run(args):
    rows, summary = audit(args.manifest, args.mixed_prompt, args.disjoint_speakers)
    report(summary)
    if not (args.train or args.score_test):
        return
    if not all(rows.values()):
        raise ValueError('need nonempty train, dev and test')
    output = private_location(args.output)
    if args.score_test:
        completed = json.loads((output / 'run.json').read_text(encoding='utf-8'))
        if completed['audit'] != summary:
            raise ValueError('manifest, audio or prompt changed since training')
        if (output / 'test.json').exists():
            raise ValueError('test already scored for this run')
        winner = int(completed['best_epoch'])
        checkpoint = output / f'epoch-{winner:02d}'
        if checkpoint.is_symlink() or model_digest(checkpoint) != completed['selected_sha256']:
            raise ValueError('selected checkpoint changed')
        if args.model and model_digest(args.model) != completed['base_sha256']:
            raise ValueError('base model changed')
        engine = LocalWhisper(checkpoint, args.device, completed['seed'])
        result = {'epoch': winner, 'test': engine.evaluate(rows['test'])}
        if args.model:
            del engine
            base = LocalWhisper(args.model, args.device, completed['seed'])
            result['baseline_test'] = base.evaluate(rows['test'])
            result['improved_test_wer'] = result['test']['all']['wer'] < result['baseline_test']['all']['wer']
        save_report(output, 'test.json', result)
        report(result)
        return
    if output.exists() or output.is_relative_to(args.model.resolve()):
        raise ValueError('use a new output directory outside the base model')
    engine = LocalWhisper(args.model, args.device, args.seed)
    base_digest = model_digest(args.model)
    for clip in rows['train']:
        engine.target(clip)
    output.mkdir(mode=0o700, parents=True, exist_ok=False)
    baseline = engine.evaluate(rows['dev'])
    report({'baseline_dev': baseline})
    save_report(output, 'baseline.json', baseline)
    optimizer = engine.torch.optim.AdamW(engine.model.parameters(), lr=args.lr)
    rng = random.Random(args.seed)
    history = []
    for epoch in range(1, args.epochs + 1):
        engine.model.train()
        rng.shuffle(rows['train'])
        losses = []
        for start in range(0, len(rows['train']), args.batch_size):
            loss = engine.step(rows['train'][start:start + args.batch_size], optimizer)
            losses.append(loss)
            if len(losses) % 50 == 0:
                report({'epoch': epoch, 'step': len(losses), 'loss': loss})
        result = {'epoch': epoch, 'steps': len(losses), 'mean_batch_loss': sum(losses) / len(losses),
                  'dev': engine.evaluate(rows['dev'])}
        stage = output / f'epoch-{epoch:02d}.partial'
        stage.mkdir(mode=0o700)
        engine.model.save_pretrained(stage, safe_serialization=True)
        engine.proc.save_pretrained(stage)
        save_report(stage, 'metrics.json', result)
        stage.rename(output / f'epoch-{epoch:02d}')
        history.append(result)
        report(result)
    best = min(history, key=lambda r: (r['dev']['all']['wer'], r['dev']['all']['cer']))
    outcome = {'best_epoch': best['epoch'],
               'improved_dev_wer': best['dev']['all']['wer'] < baseline['all']['wer']}
    selected = output / f"epoch-{best['epoch']:02d}"
    save_report(output, 'run.json', dict(outcome, audit=summary, baseline_dev=baseline, epochs=history,
                                        base_sha256=base_digest, selected_sha256=model_digest(selected),
                                        seed=args.seed, lr=args.lr, batch_size=args.batch_size))
    report(outcome)


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path)
    parser.add_argument('--mixed-prompt', choices=('he', 'yi'))
    parser.add_argument('--disjoint-speakers', action='store_true')
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument('--train', action='store_true')
    mode.add_argument('--score-test', action='store_true')
    mode.add_argument('--dry-run', action='store_true')
    parser.add_argument('--model', type=Path)
    parser.add_argument('--output', type=Path)
    parser.add_argument('--device', choices=('cpu', 'cuda'), default='cpu')
    parser.add_argument('--epochs', type=int, default=1)
    parser.add_argument('--batch-size', type=int, default=1)
    parser.add_argument('--lr', type=float, default=1e-5)
    parser.add_argument('--seed', type=int, default=42)
    args = parser.parse_args(argv)
    if args.train and not args.model:
        parser.error('--train requires --model')
    if (args.train or args.score_test) and not args.output:
        parser.error('provide --output for training or scoring')
    if min(args.epochs, args.batch_size) < 1 or not math.isfinite(args.lr) or args.lr <= 0:
        parser.error('epochs, batch size and learning rate must be positive')
    try:
        run(args)
    except (ValueError, OSError, ImportError, RuntimeError) as exc:
        parser.error(str(exc))


if __name__ == '__main__':
    main()
