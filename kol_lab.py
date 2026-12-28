"""Offline corpus tools for Kol. Never accepts a match as a verified transcript."""
import argparse
from collections import defaultdict, Counter
from difflib import SequenceMatcher
import hashlib
import json
from pathlib import Path
import re
import tempfile
import unicodedata
import zipfile

from kol_train import audit, private_location, metrics


def save_new(dest, obj):
    dest = private_location(dest)
    with dest.open('x', encoding='utf-8') as target:
        json.dump(obj, target, ensure_ascii=False, indent=2)


def combine(paths, destination, separate=False):
    out = private_location(destination)
    if out.exists():
        raise ValueError('choose a new private output directory')
    with tempfile.TemporaryDirectory(dir=out.parent) as staging:
        temp = Path(staging) / 'bundle'
        temp.mkdir()
        (temp / 'audio').mkdir()
        manifest = temp / 'manifest.jsonl'
        count = 0
        with manifest.open('x', encoding='utf-8') as rows:
            for path in paths:
                with zipfile.ZipFile(path) as z:
                    names = z.namelist()
                    if len(names) > 5001 or len(names) != len(set(names)):
                        raise ValueError('oversized or ambiguous package')
                    meta = z.getinfo('manifest.jsonl')
                    if meta.file_size > 8_000_000:
                        raise ValueError('oversized manifest')
                    seen, size = set(), 0
                    for line in z.read(meta).decode('utf-8-sig').splitlines():
                        record = json.loads(line)
                        name = record['audio']
                        if not re.fullmatch(r'audio/[a-zA-Z0-9_-]{1,100}\.wav', name) or name in seen:
                            raise ValueError('invalid WAV path')
                        seen.add(name)
                        member = z.getinfo(name)
                        size += member.file_size
                        if member.file_size > 1_000_000 or size > 42_000_000:
                            raise ValueError('oversized audio')
                        count += 1
                        record['audio'] = f'audio/{count:08d}.wav'
                        (temp / record['audio']).write_bytes(z.read(member))
                        print(json.dumps(record, ensure_ascii=False), file=rows)
                    if not seen or seen != set(names) - {'manifest.jsonl'}:
                        raise ValueError('empty or unexpected package members')
        _, summary = audit(manifest, 'he', separate)
        summary.pop('mixed_prompt')
        summary.pop('corpus_sha256')
        # Same parent and filesystem. No partial output on validation failure.
        if out.exists():
            raise ValueError('output already exists')
        temp.rename(out)
        return summary


def normalize(raw):
    return re.sub('[^א-תa-z0-9]', '', unicodedata.normalize('NFKD', raw).lower())


def phonetic(s):
    return re.sub(r'(.)\1+', r'\1', re.sub('[אהויוע]', '', s.translate(
        str.maketrans('םןךףץתטשח', 'מנכפצסססכ'))))


def terms(text):
    return [(token, normalize(token)) for token in text.split() if normalize(token)]


def align(project, source):
    """Pin unique phrase anchors, then test bounded phonetic and lexical similarity."""
    data = terms(source)
    if len(data) > 500_000:
        raise ValueError('split source by volume')
    if not data:
        raise ValueError('empty source')
    words = [k for _, k in data]
    loc = defaultdict(list)
    for j, w in enumerate(words):
        for token in ((w,), tuple(words[j:j+2])):
            if len(loc[token]) < 17:
                loc[token].append(j)
    digest = hashlib.sha256(source.encode()).hexdigest()
    cursor = 0
    matches = 0
    for row in project['rows']:
        if len(row.get('advice', [])) >= 10 or row.get('ok') or row['a'].startswith('['):
            continue
        ts = terms(row['a'])
        heard = [n for _, n in ts]
        n = len(heard)
        if not 5 <= n <= 160:
            continue
        offsets = Counter()
        for i, word in enumerate(heard):
            for query in ((word,), tuple(heard[i:i+2])):
                hits = loc.get(query, ())
                if len(hits) > 16:
                    continue
                for h in hits:
                    if h >= cursor:
                        offsets[max(cursor, h-i)] += len(query)
        options = {}
        for off, _ in offsets.most_common(6):
            start = max(cursor, off-5)
            near = words[start:off+n+6]
            blocks = [b for b in SequenceMatcher(None, heard, near, autojunk=False).get_matching_blocks() if b.size]
            if not blocks or sum(b.size for b in blocks) < max(4, .55*n):
                continue
            a, b = blocks[0], blocks[-1]
            lo = max(start, start+a.b-a.a)
            hi = min(len(words), start+b.b+n-b.a)
            expected = words[lo:hi]
            if not .75*n <= len(expected) <= 1.25*n:
                continue
            def score(mapper):
                return SequenceMatcher(None, list(map(mapper, heard)),
                                       list(map(mapper, expected)), autojunk=False).ratio()
            similarity = .8*score(str) + .2*score(phonetic)
            if similarity >= .68:
                options[lo, hi] = similarity
        if not options:
            continue
        (lo, hi), confidence = max(options.items(), key=lambda v: v[1])
        if any((j <= lo or i >= hi) and s >= confidence-.05 for (i, j), s in options.items()):
            continue
        candidate = ' '.join(raw for raw, _ in data[lo:hi])
        if len(candidate) > 4000:
            continue
        cursor = hi
        matches += 1
        row['match'] = {'firstWord': lo, 'afterWord': hi, 'similarity': round(confidence, 3),
                        'sourceSha256': digest, 'verified': False}
        row.setdefault('advice', []).append({'by': 'טקסט מקביל · התאמה משוערת', 'text': candidate})
    return matches


def compare(manifest, predictions, split):
    audit(manifest, 'he')
    refs = {}
    for raw in manifest.read_text(encoding='utf-8-sig').splitlines():
        if raw.strip():
            row = json.loads(raw)
            if row['split'] == split:
                refs[row['id']] = row
    if not refs:
        raise ValueError('empty split')
    result = {}
    for path in predictions:
        if path.stem in result:
            raise ValueError('duplicate model name')
        hyp = {}
        for raw in path.read_text(encoding='utf-8-sig').splitlines():
            r = json.loads(raw)
            if r['id'] in hyp or not isinstance(r['text'], str):
                raise ValueError('invalid or duplicate hypothesis')
            hyp[r['id']] = r['text']
        if hyp.keys() != refs.keys():
            raise ValueError('IDs must match exactly, include empty predictions')
        def text(s):
            return ' '.join(k for _, k in terms(s))
        if any(not text(r['text']) for r in refs.values()):
            raise ValueError('empty reference after normalization')
        result[path.stem] = metrics((r['lang'], text(r['text']), text(hyp[i])) for i,r in refs.items())
    return result


def predict(manifest, weights, output, split, lang, backend, cuda):
    """Produce ASR-only predictions. Reference words are never passed to the model."""
    import time
    import numpy as np
    from kol_train import read_pcm
    _, summary = audit(manifest, lang)
    out = private_location(output)
    if out.exists() or out.is_relative_to(weights.resolve()) or out.is_relative_to(manifest.resolve().parent):
        raise ValueError('choose a new predictions file outside corpus and model directories')
    rows = [json.loads(line) for line in manifest.read_text(encoding='utf-8-sig').splitlines() if line.strip()]
    rows = [r for r in rows if r['split'] == split]
    if not rows:
        raise ValueError('empty split')
    if backend in ('zip', 'beam'):
        import kol_archive
        if cuda or any(r['lang'] == 'yi' or r['lang'] == 'mixed' and lang == 'yi' for r in rows):
            raise ValueError('Zipformer requires Hebrew CPU recordings')
        model = kol_archive.load_zip(weights, backend == 'beam')
        def decode(pcm, language):
            return kol_archive.zip_decode(model, pcm)[0]
    else:
        from faster_whisper import WhisperModel
        model = WhisperModel(str(weights.resolve(strict=True)), device='cuda' if cuda else 'cpu',
                             compute_type='float16' if cuda else 'int8', local_files_only=True)
        def decode(pcm, language):
            parts, _ = model.transcribe(pcm, language=language, beam_size=1, temperature=0.,
                                        condition_on_previous_text=False, without_timestamps=True,
                                        no_speech_threshold=None)
            return ' '.join(s.text.strip() for s in parts)
    total = 0
    with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
        temp = Path(tmp) / 'predictions'
        begin = time.monotonic()
        with temp.open('x', encoding='utf-8') as target:
            for r in rows:
                pcm = np.frombuffer(read_pcm(manifest.parent/r['audio']), dtype='<i2').astype(np.float32)/32768
                total += len(pcm)
                hyp = decode(pcm, lang if r['lang']=='mixed' else r['lang'])
                print(json.dumps({'id':r['id'], 'text':hyp}, ensure_ascii=False), file=target)
        elapsed = time.monotonic()-begin
        if out.exists():
            raise ValueError('prediction file exists')
        temp.rename(out)
    return {'split':split, 'clips':len(rows), 'audio_seconds':total/16000,
            'elapsed_without_load':elapsed, 'speed':total/(16000*elapsed),
            'corpus':summary['corpus_sha256'], 'backend':backend}


def learn(manifest, predictions, output):
    """Export only auditable candidate pairs seen in multiple training sessions."""
    audit(manifest, 'he')
    training = {}
    for raw in manifest.read_text(encoding='utf-8-sig').splitlines():
        if raw.strip():
            row = json.loads(raw)
            if row['split']=='train':
                training[row['id']] = row
    proposed = defaultdict(lambda: defaultdict(set))
    seen = set()
    clean = lambda s: re.sub('[^א-תa-zA-Z0-9׳״]', '', s)
    for raw in predictions.read_text(encoding='utf-8-sig').splitlines():
        r = json.loads(raw)
        if r['id'] in seen or r['id'] not in training:
            raise ValueError('only one prediction per training ID, no test or dev')
        seen.add(r['id'])
        row = training[r['id']]
        a, b = terms(r['text']), terms(row['text'])
        runs = SequenceMatcher(None, [n for _,n in a], [n for _,n in b], autojunk=False)
        for op, i, j, lo, hi in runs.get_opcodes():
            if op != 'replace' or max(j-i, hi-lo) > 4:
                continue
            wrong = ' '.join(clean(s) for s,_ in a[i:j])
            right = ' '.join(clean(s) for s,_ in b[lo:hi])
            if not all(3 <= len(s) <= 80 and re.fullmatch('[א-ת ׳״]+',s) for s in (wrong,right)):
                continue
            proposed[wrong][right].add(' '.join(unicodedata.normalize('NFC',row['group']).casefold().split()))
    if not training or seen != training.keys():
        raise ValueError('complete training predictions required')
    choices = []
    for wrong, variants in proposed.items():
        if len(variants) != 1:
            continue
        right, groups = next(iter(variants.items()))
        a,b=phonetic(normalize(wrong)),phonetic(normalize(right))
        if len(groups)>=2 and min(len(a),len(b))>=2 and SequenceMatcher(None,a,b).ratio()>=.65:
            choices.append((len(groups),wrong,right))
    choices.sort(reverse=True)
    save_new(output, {'format':'kol-dictionary-1', 'proposed':True,
                      'terms':[[a,b] for _,a,b in choices[:2000]],
                      'sessions':[n for n,_,_ in choices[:2000]]})
    return {'proposed':min(2000,len(choices)), 'verified':False}


def main():
    p = argparse.ArgumentParser()
    subs = p.add_subparsers(dest='task', required=True)
    merge = subs.add_parser('combine')
    merge.add_argument('output', type=Path)
    merge.add_argument('packages', nargs='+', type=Path)
    merge.add_argument('--disjoint-speakers', action='store_true')
    link = subs.add_parser('align')
    for field in ('project', 'source', 'output'):
        link.add_argument(field, type=Path)
    score = subs.add_parser('score')
    score.add_argument('manifest', type=Path)
    score.add_argument('predictions', type=Path, nargs='+')
    score.add_argument('--split', choices=['dev','test'], default='dev')
    run = subs.add_parser('predict')
    for k in ('manifest','weights','output'):
        run.add_argument(k,type=Path)
    run.add_argument('--split',choices=['train','dev','test'],default='dev')
    run.add_argument('--mixed-prompt',choices=['he','yi'],default='he')
    run.add_argument('--backend',choices=['ct2','zip','beam'],default='ct2')
    run.add_argument('--cuda',action='store_true')
    mine = subs.add_parser('learn')
    for k in ('manifest','predictions','output'):
        mine.add_argument(k,type=Path)
    args = p.parse_args()
    if args.task == 'predict':
        summary = predict(args.manifest,args.weights,args.output,args.split,args.mixed_prompt,args.backend,args.cuda)
    elif args.task == 'learn':
        summary = learn(args.manifest,args.predictions,args.output)
    elif args.task == 'combine':
        summary = combine(args.packages, args.output, args.disjoint_speakers)
    elif args.task == 'align':
        project = json.loads(args.project.read_text(encoding='utf-8-sig'))
        summary = {'suggested': align(project, args.source.read_text(encoding='utf-8-sig'))}
        save_new(args.output, project)
    else:
        summary = compare(args.manifest, args.predictions, args.split)
    print(json.dumps(summary, indent=2))


if __name__ == '__main__':
    main()
