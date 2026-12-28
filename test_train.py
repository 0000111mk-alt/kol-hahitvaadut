"""Synthetic, offline tests. Set KOL_TEST_WHISPER=1 for a real CPU training step."""
from contextlib import redirect_stdout, redirect_stderr
import io
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import wave

import kol_train as train


class TrainTests(unittest.TestCase):
    def setUp(self):
        tmp = TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.manifest = self.root / 'clips.jsonl'
        (self.root / 'audio').mkdir()
        self.rows = []
        for i, (split, lang, text) in enumerate(zip(train.SPLITS, train.LANGS, ('שלום', 'גוט', 'גוט שבת'))):
            rel = f'audio/{i}.wav'
            self.wav(self.root / rel, i+1)
            self.rows.append(dict(audio=rel, text=text, lang=lang, split=split, group=f'group-{i}',
                                  speaker=f'spk-{i}', id=f'id-{i}', verified=True, trainingAllowed=i == 0))
        self.write()

    def wav(self, path, n, count=1600, rate=16000):
        with wave.open(str(path), 'wb') as f:
            f.setparams((1, 2, rate, 0, 'NONE', ''))
            f.writeframes((n.to_bytes(2, 'little') + b'\0\0') * (count // 2))

    def write(self):
        self.manifest.write_text(''.join(json.dumps(row) + '\n' for row in self.rows), encoding='utf-8')

    def check(self, **kw):
        self.write()
        return train.audit(self.manifest, 'yi', **kw)

    def test_audit_read_only_no_transcript(self):
        before = set(self.root.rglob('*'))
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            train.main([str(self.manifest), '--mixed-prompt', 'yi'])
        info = json.loads(stdout.getvalue())
        self.assertEqual(info['splits']['train']['count'], 1)
        self.assertEqual(before, set(self.root.rglob('*')))
        self.assertNotIn('group-1', stdout.getvalue())
        self.assertNotIn('שלום', json.dumps(info, ensure_ascii=False))
        self.assertEqual(self.check()[0]['test'][0].prompt, 'yi')
        with self.assertRaisesRegex(ValueError, 'mixed-prompt'):
            train.audit(self.manifest)

    def test_invalid_fields(self):
        for field, value in [('trainingAllowed', 1), ('verified', 'true'), ('text', '  '),
                             ('text', '<|translate|>'), ('id', 'id-1'), ('group', 'Group-1'),
                             ('split', 'bad'), ('lang', 'bad'), ('audio', '../other.wav'),
                             ('audio', str(self.root / 'audio/0.wav'))]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                old = self.rows[0][field]
                self.rows[0][field] = value
                self.check()
            self.rows[0][field] = old

    def test_speaker_policy(self):
        self.rows[1]['speaker'] = self.rows[0]['speaker']
        self.assertEqual(self.check()[1]['speaker_overlaps'], 1)
        with self.assertRaisesRegex(ValueError, 'speaker'):
            self.check(disjoint_speakers=True)

    def test_pcm_checks(self):
        path = self.root / 'audio/1.wav'
        for n, count, rate in [(1, 1600, 16000), (0, 1600, 16000), (2, 480002, 16000),
                               (2, 1600, 8000), (2, 0, 16000)]:
            self.wav(path, n, count, rate)
            with self.assertRaises(ValueError):
                self.check()
        self.wav(path, 2)
        path.write_bytes(path.read_bytes()[:-4])
        with self.assertRaisesRegex(ValueError, 'truncated'):
            self.check()

    def test_forbid_git_output(self):
        (self.root / '.git').mkdir()
        with self.assertRaisesRegex(ValueError, 'outside'):
            train.private_location(self.root / 'nested' / 'run')

    def test_metrics(self):
        result = train.metrics([('he', 'א ב', 'א ג'), ('yi', 'ג', '')])
        self.assertAlmostEqual(result['all']['wer'], 2/3)
        self.assertEqual(result['all']['cer'], 0.5)
        self.assertEqual(result['yi']['wer'], 1.0)

    def test_split_guard(self):
        rows, _ = self.check()
        engine = train.LocalWhisper.__new__(train.LocalWhisper)
        with self.assertRaisesRegex(ValueError, 'non-training'):
            engine.step(rows['train'] + rows['dev'], None)
        with self.assertRaisesRegex(ValueError, 'non-training'):
            engine.step(rows['test'], None)

    @unittest.skipUnless(os.environ.get('KOL_TEST_WHISPER') == '1', 'opt-in CPU smoke')
    def test_real_step(self):
        import torch
        from transformers import (WhisperConfig, WhisperFeatureExtractor, WhisperForConditionalGeneration,
                                  WhisperProcessor, WhisperTokenizer)
        from transformers.models.whisper.tokenization_whisper import bytes_to_unicode
        from safetensors.torch import load_file
        torch.set_num_threads(1)
        torch.manual_seed(5)
        base = self.root / 'model'
        base.mkdir()
        tokens = ['<|endoftext|>', '<|startoftranscript|>', '<|he|>', '<|yi|>',
                  '<|transcribe|>', '<|translate|>', '<|notimestamps|>']
        vocab = {v: i for i, v in enumerate([*bytes_to_unicode().values(), *tokens])}
        (base / 'vocab.json').write_text(json.dumps(vocab), encoding='utf-8')
        (base / 'merges.txt').write_text('#version: 0.2\n', encoding='utf-8')
        tokenizer = WhisperTokenizer(str(base / 'vocab.json'), str(base / 'merges.txt'),
                                     additional_special_tokens=tokens[1:], pad_token=tokens[0])
        extractor = WhisperFeatureExtractor(feature_size=8, chunk_length=1)
        WhisperProcessor(extractor, tokenizer).save_pretrained(base)
        cfg = WhisperConfig(vocab_size=len(vocab), num_mel_bins=8, d_model=8,
                            encoder_layers=1, decoder_layers=1,
                            encoder_attention_heads=1, decoder_attention_heads=1,
                            encoder_ffn_dim=16, decoder_ffn_dim=16,
                            max_source_positions=50, max_target_positions=24,
                            pad_token_id=256, eos_token_id=256, bos_token_id=256,
                            decoder_start_token_id=257, suppress_tokens=None,
                            begin_suppress_tokens=None)
        model = WhisperForConditionalGeneration(cfg)
        gen = model.generation_config
        gen._from_model_config = False
        gen.max_length = 24
        gen.is_multilingual = True
        gen.lang_to_id = {'<|he|>': 258, '<|yi|>': 259}
        gen.task_to_id = {'transcribe': 260, 'translate': 261}
        gen.no_timestamps_token_id = 262
        model.save_pretrained(base)
        out = self.root / 'out'
        common = [str(self.manifest), '--mixed-prompt', 'he', '--output', str(out)]
        for i, (lang, text) in enumerate([('yi', 'גוט'), ('mixed', 'גוט שבת')], start=3):
            rel = f'audio/{i}.wav'
            self.wav(self.root / rel, i+1, count=1000*i)
            self.rows.append(dict(audio=rel, text=text, lang=lang, split='train', group=f'group-{i}',
                                  speaker=f'spk-{i}', id=f'id-{i}', verified=True, trainingAllowed=True))
        self.write()
        train.main(common + ['--train', '--model', str(base), '--batch-size', '3'])
        info = json.loads((out / 'run.json').read_text())
        self.assertEqual(info['epochs'][0]['steps'], 1)
        self.assertNotIn('test', info['epochs'][0])
        key = 'model.encoder.conv1.weight'
        before = load_file(base / 'model.safetensors')[key]
        after = load_file(out / 'epoch-01' / 'model.safetensors')[key]
        self.assertFalse(torch.equal(before, after))
        score = common + ['--score-test', '--model', str(base)]
        self.rows[2]['text'] += '!'
        self.write()
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            train.main(score)
        self.assertFalse((out / 'test.json').exists())
        self.rows[2]['text'] = self.rows[2]['text'][:-1]
        self.write()
        train.main(score)
        result = json.loads((out / 'test.json').read_text())
        self.assertEqual(result['test']['mixed']['utterances'], 1)
        self.assertEqual(result['baseline_test']['mixed']['utterances'], 1)
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            train.main(score)


if __name__ == '__main__':
    unittest.main()
