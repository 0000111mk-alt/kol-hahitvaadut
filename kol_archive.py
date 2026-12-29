"""Kol archive runner. No cloud APIs, webserver or uploads. Python 3.10+."""
import argparse
import contextlib
import difflib
import hashlib
import itertools
import json
import math
import os
from pathlib import Path
import re
import signal
import sqlite3
import sys
import threading
import time
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor

RATE = 16000
EXTENSIONS = {'.wav', '.mp3', '.m4a', '.flac', '.ogg', '.opus', '.mp4', '.aac', '.webm', '.wma'}
REPO = 'https://huggingface.co/ivrit-ai/zipformer2-66m-streaming-he/resolve/main/sherpa-onnx/'
FILES = {
    'decoder.int8.onnx': 'feb03e7c8aa761593a9284a6fa1e91259be3702de75f630062256c1a59c5a906',
    'encoder.int8.onnx': '6c6febcb74a09435315a1d872a6539f6e7fc2c333533f14c74edc0e85c49ffcd',
    'joiner.int8.onnx': '1d2c6d8e6dabc5eb52de52e95718e9bdfbffbfe7ead3808fb5ffd74e83bd9cae',
    'tokens.txt': 'e4ebb5e72a6aeef47437a55fa2308ebbedb7c51c557de7a89bf965c23ea9af4a'}
MODELS = {'large': ('whisper-large-v3-ct2', 'he'), 'turbo': ('whisper-large-v3-turbo-ct2', 'he'),
          'yi': ('yi-whisper-large-v3-turbo-ct2', 'yi'),
          'yi-large': ('yi-whisper-large-v3-ct2', 'yi')}
CASCADE = {'he': ('turbo', 'large'), 'yi': ('yi', 'yi-large')}
ENGINE_IDS = {'turbo': 'ctfast', 'large': 'ctlarge', 'yi': 'ctyi', 'yi-large': 'ctyifull'}
DEFAULT_LOGPROB = -.75
STOP = threading.Event()
LOCAL = threading.local()
HEAVY_LOCK = threading.Lock()
WRITE = threading.Lock()


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(2**20), b''):
            h.update(chunk)
    return h.hexdigest()


def prepare(folder):
    folder.mkdir(parents=True, exist_ok=True)
    for name, expected in FILES.items():
        target = folder / name
        if target.is_file() and digest(target) == expected:
            continue
        print('Downloading public model:', name, flush=True)
        part = folder / (name + '.' + uuid.uuid4().hex + '.part')
        try:
            with urllib.request.urlopen(REPO + name, timeout=180) as src, part.open('xb') as f:
                for block in iter(lambda: src.read(2**20), b''):
                    f.write(block)
            if digest(part) != expected:
                raise ValueError('Model verification failed for ' + name)
            os.replace(part, target)
        finally:
            part.unlink(missing_ok=True)


def load_zip(path, beam):
    import sherpa_onnx
    weights = {k: str(path / (k + '.int8.onnx')) for k in ['encoder', 'decoder', 'joiner']}
    return sherpa_onnx.OnlineRecognizer.from_transducer(
        tokens=str(path / 'tokens.txt'), num_threads=1,
        decoding_method='modified_beam_search' if beam else 'greedy_search', **weights)


def zip_decode(model, samples):
    import numpy as np
    stream = model.create_stream()
    # Flush look-ahead and the last partial 1.28 s encoder block. Padding is never counted.
    stream.accept_waveform(RATE, np.pad(samples, (0, 31000)))
    stream.input_finished()
    while model.is_ready(stream):
        model.decode_stream(stream)
    text = model.get_result(stream).strip()
    times, pieces, scores = model.timestamps(stream), model.tokens(stream), model.ys_probs(stream)
    marks, space = [], True
    for i, (piece, stamp) in enumerate(zip(pieces, times)):
        ms = min(round(stamp * 1000), round(len(samples) / 16))
        for ch in piece:
            if ch.isspace():
                space = True
                continue
            if space:
                marks.append([ms, ms, 0])
            marks[-1][1] = ms
            if i < len(scores) and scores[i] < -2.1:
                marks[-1][2] = 1
            space = False
    return text, marks if len(marks) == len(text.split()) else []


def select_stereo(pair, channel):
    """Choose one channel for cancellation or a dead channel, otherwise preserve both."""
    import numpy as np
    left, right = pair
    if channel == 'left':
        return left
    if channel == 'right':
        return right
    mix = (left + right) * .5
    if channel == 'auto':
        a, b = np.mean(pair**2, axis=1, dtype=np.float64)
        strong = max(a, b)
        if min(a, b) < .0025 * strong or np.mean(mix**2) < .16 * strong:
            return left if a >= b else right
    return mix


def read_pcm(path, channel='mix'):
    import av
    import numpy as np
    with av.open(str(path)) as container:
        if not container.streams.audio:
            raise ValueError('No audio stream')
        stereo = channel != 'mix' and container.streams.audio[0].codec_context.channels == 2
        resampler = av.AudioResampler(format='fltp', layout='stereo' if stereo else 'mono', rate=RATE)
        # Base auto choices on fixed half seconds, independent of codec packet sizes.
        if stereo:
            buf = np.empty((2, RATE // 2), dtype='float32')
            used = 0
        for frame in itertools.chain(container.decode(audio=0), [None]):
            if STOP.is_set():
                return
            for block in resampler.resample(frame):
                pcm = block.to_ndarray()
                if not stereo:
                    yield pcm[0]
                    continue
                while pcm.shape[1]:
                    n = min(buf.shape[1] - used, pcm.shape[1])
                    buf[:, used:used+n] = pcm[:, :n]
                    used += n
                    pcm = pcm[:, n:]
                    if used == buf.shape[1]:
                        yield select_stereo(buf, channel).copy()
                        used = 0
        if stereo and used:
            yield select_stereo(buf[:, :used], channel).copy()


def windows(chunks, skip):
    import numpy as np
    buf = np.empty(28 * RATE, dtype='float32')
    filled = 0
    for chunk in chunks:
        if skip:
            n = min(skip, len(chunk))
            chunk, skip = chunk[n:], skip - n
        while len(chunk):
            n = min(len(buf)-filled, len(chunk))
            buf[filled:filled+n] = chunk[:n]
            chunk, filled = chunk[n:], filled+n
            if filled == len(buf):
                energy = np.mean(np.square(buf[-8*RATE:].reshape(80, -1)), axis=1)
                # Prefer a stable quiet 200 ms span near the end. No samples discarded.
                spans = np.maximum(energy[:-1], energy[1:])
                cut = len(buf)
                if spans.min() < max(1e-9, .12 * energy.mean()):
                    cut = 20*RATE + (len(spans)-int(spans[::-1].argmin()))*1600
                yield buf[:cut].copy()
                filled -= cut
                buf[:filled] = buf[cut:]
    if skip and not STOP.is_set():
        raise ValueError('Saved position exceeds audio')
    if filled and not STOP.is_set():
        yield buf[:filled].copy()


def cascade_cut(raw):
    """Choose the next boundary from at most 30 s. Only near-zero spans can bypass ASR."""
    import numpy as np
    step = RATE // 50
    frames = raw[:len(raw)//step*step].reshape(-1, step)
    # Keep 200 ms on each side of a speech island. Exact frame positions make
    # this reproducible after re-opening a checkpoint, even with different packet sizes.
    if len(frames) >= 55:
        silent = np.max(np.abs(frames), axis=1) < .00001
        edges = np.flatnonzero(np.diff(np.r_[False, silent, False])).reshape(-1, 2)
        for start, end in edges:
            if start == 0 and end >= 55:
                if end == len(frames) and np.max(np.abs(raw[-step:])) < .00001:
                    return min(len(raw), 28*RATE), 'silence'
                return min((int(end)-10)*step, 28*RATE), 'silence'
            if end-start >= 75 and start+10 <= 28*50:
                return (int(start)+10)*step, 'pause'
    if len(raw) <= 28*RATE:
        return len(raw), 'end'
    # Look for a sustained dip of at least 240 ms. Using the loudest frame
    # in a candidate span avoids cutting on single-sample dips between syllables.
    rms = np.sqrt(np.mean(frames**2, axis=1, dtype=np.float64))
    spans = np.lib.stride_tricks.sliding_window_view(rms, 12).max(axis=1)
    centers = np.arange(len(spans)) + 6
    peak = max(float(np.percentile(rms, 90)), 1e-8)
    choices = np.flatnonzero((centers >= 16*50) & (centers <= 27*50) & (spans < .24*peak))
    if len(choices):
        # Prefer later pauses if their levels are similar.
        scores = spans[choices]/peak + .01*(27-centers[choices]/50)
        return int(centers[choices[scores.argmin()]])*step, 'pause'
    # Keep at least two seconds for the next row, even at EOF.
    return min(28*RATE, (len(raw)-2*RATE)//step*step), 'limit'


def cascade_windows(chunks, skip):
    """Bound memory independently of source length. No source samples are discarded."""
    import numpy as np
    buf = np.empty(30*RATE, dtype='float32')
    filled = 0
    for chunk in chunks:
        if skip:
            n = min(skip, len(chunk))
            chunk, skip = chunk[n:], skip-n
        while len(chunk) and not STOP.is_set():
            n = min(len(buf)-filled, len(chunk))
            buf[filled:filled+n] = chunk[:n]
            chunk, filled = chunk[n:], filled+n
            if filled == len(buf):
                cut, boundary = cascade_cut(buf)
                yield buf[:cut].copy(), boundary
                filled -= cut
                buf[:filled] = buf[cut:]
    if skip and not STOP.is_set():
        raise ValueError('Saved position exceeds audio')
    while filled and not STOP.is_set():
        cut, boundary = cascade_cut(buf[:filled])
        yield buf[:cut].copy(), boundary
        filled -= cut
        buf[:filled] = buf[cut:cut+filled]


def with_context(chunks, skip, margin):
    """Carry raw left/right context separately. The core alone advances the checkpoint."""
    import numpy as np
    source = iter(chunks)
    left = np.empty(0, dtype='float32')
    while skip:
        raw = next(source, None)
        if raw is None:
            if STOP.is_set():
                return
            raise ValueError('Saved position exceeds audio')
        n = min(skip, len(raw))
        if skip - n < margin:
            left = np.concatenate((left, raw[:n]))[-margin:]
        skip -= n
        if n < len(raw):
            source = itertools.chain([raw[n:]], source)
    cores = windows(source, 0)
    current = next(cores, None)
    while current is not None:
        following = next(cores, None)
        right = following[:margin] if following is not None else current[:0]
        yield current, (left, right)
        left, current = current[-margin:], following


def decode_core(model, samples, context, enhance, row):
    """Assign a word to the half-open core containing its acoustic midpoint."""
    import numpy as np
    if context is None:
        return zip_decode(model, samples)
    left, right = context
    if not len(left) and not len(right):
        return zip_decode(model, samples)
    combined = np.concatenate((condition(left, enhance), samples, condition(right, enhance)))
    text, marks = zip_decode(model, combined)
    words, trimmed = [], []
    start, end = len(left), len(left) + len(samples)
    for word, (a, b, weak) in zip(text.split(), marks):
        if start <= (a+b)*8 < end:
            words.append(word)
            trimmed.append([max(0, round(a-start/16)), min(round(len(samples)/16), round(b-start/16)), weak])
    if not words or len(marks) != len(text.split()):
        # Without a safe alignment never borrow neighbouring words.
        row['contextFallback'] = True
        return zip_decode(model, samples)
    return ' '.join(words), trimmed


def condition(raw, enhance=False):
    """Return a separate recognition signal. Do not mutate checkpoint or review inputs."""
    import numpy as np
    if not len(raw):
        return raw
    peak = float(np.max(np.abs(raw)))
    if not enhance:
        return raw * min(12, .65/peak) if 0 < peak < .22 else raw
    # Subtract a centred moving average to suppress DC and low rumble, without delay.
    width = 201
    pad = np.pad(raw, width//2, mode='reflect')
    sums = np.cumsum(np.pad(pad, (1, 0)), dtype=np.float64)
    clean = raw - ((sums[width:] - sums[:-width]) / width).astype('float32')
    # Bound gain by adjacent peaks. One click should not mute an entire quiet window.
    size = RATE // 4
    blocks = np.pad(clean, (0, -len(clean)%size)).reshape(-1, size)
    peaks = np.max(np.abs(blocks), axis=1)
    levels = np.sqrt(np.mean(blocks**2, axis=1))
    gain = np.minimum(.88/np.maximum(peaks, 1e-6), np.clip(.075/np.maximum(levels, 1e-6), 1, 24))
    edges = np.pad(gain, 1, mode='edge')
    curve = np.minimum(edges[:-1], edges[1:])
    factor = np.interp(np.arange(len(clean)), np.arange(len(curve))*size, curve)
    return clean * factor.astype('float32')


def acoustic(raw):
    import numpy as np
    if not len(raw) or not np.isfinite(raw).all():
        raise ValueError('Invalid PCM')
    mag = np.abs(raw)
    peak = float(mag.max())
    frames = np.pad(raw, (0, -len(raw)%800)).reshape(-1, 800)
    rms = np.sqrt(np.mean(frames**2, axis=1, dtype=np.float64))
    floor, high = np.percentile(rms, [10, 90])
    db = lambda level: round(float(20*np.log10(max(level, 1e-6))), 1)
    flags = []
    if peak < .00001:
        flags.append('silence')
    elif high < .006:
        flags.append('quiet')
    elif floor > .008 and high < 2*floor and len(frames) >= 40:
        flags.append('steady')
    clipped = float(np.mean(mag >= .999))
    if clipped > .001:
        flags.append('clipping')
    return {'peakDb': db(peak), 'p10Db': db(floor), 'p90Db': db(high),
            'clipped': round(clipped, 5), 'flags': flags}


def suspect(text, seconds, marks, aliases):
    if not text:
        return 'לא פוענח'
    if len(text.split()) < seconds * .42:
        return 'מעט מילים ביחס למשך'
    if re.search(r'(.{5,35}?)\1{2,}', text):
        return 'חזרה לבדיקה'
    if any(word in text for word in aliases):
        return 'ביטוי מהמילון'
    if marks and sum(m[2] for m in marks) >= max(3, .25 * len(marks)):
        return 'מילים בספק בזיהוי הקולי'
    return ''


def prepare_row(raw, config):
    import numpy as np
    primary = 'ct'+config.mode if config.mode in MODELS else 'zip'
    if config.mode == 'cascade':
        primary = ENGINE_IDS[CASCADE[config.lang][0]]
    row = {'engine': primary, 'acoustic': acoustic(raw)}
    samples = condition(raw, getattr(config, 'enhance', False))
    if 'silence' in row['acoustic']['flags'] or np.max(np.abs(samples)) < .00001:
        row.update(a='[שמע חלש או שקט]', reason='שמע חלש או שקט')
        if 'silence' not in row['acoustic']['flags']:
            row['acoustic']['flags'].append('silence')
    return row, samples


def whisper_options(config, checking=False):
    fast = config.mode == 'turbo' or (config.mode == 'cascade' and not checking)
    beam = getattr(config, 'review_beam', None) if checking else None
    return dict(language=config.lang, beam_size=1 if fast else (beam or 5),
                temperature=0.0, condition_on_previous_text=False, initial_prompt=config.prompt or None,
                without_timestamps=True, no_speech_threshold=None, repetition_penalty=1.02)


def load_whisper(name, local, cuda):
    from faster_whisper import WhisperModel
    return WhisperModel(str(local) if local else 'ivrit-ai/'+MODELS[name][0],
                        local_files_only=bool(local), device='cuda' if cuda else 'cpu',
                        compute_type='float16' if cuda else 'int8', cpu_threads=4)


def cascade_model(name, local, cuda):
    # A missing model affects the whole queue. Avoid attempting the same failed
    # download/initialization for every file in a large archive.
    try:
        return load_whisper(name, local, cuda)
    except Exception:
        STOP.set()
        print('Unable to load cascade model:', name, '| remaining jobs kept pending', flush=True)
        raise


def primary_model(config):
    if config.mode == 'cascade' and not hasattr(config, 'large'):
        config.large = cascade_model(CASCADE[config.lang][0], config.local_model, config.cuda)
        if config.batch_size > 1:
            from faster_whisper import BatchedInferencePipeline
            config.batched = BatchedInferencePipeline(model=config.large)
    return config.large


def hypothesis_quality(parts, text, prompt, threshold=DEFAULT_LOGPROB):
    """Record the worst segment. These signals rank review needs, not word accuracy."""
    values = {}
    for key, field, aggregate in [('logProb', 'avg_logprob', min), ('noSpeech', 'no_speech_prob', max),
                                  ('compression', 'compression_ratio', max)]:
        numbers = [float(getattr(part, field)) for part in parts if getattr(part, field, None) is not None]
        if numbers and all(math.isfinite(n) for n in numbers):
            values[key] = round(aggregate(numbers), 4)
    flags = []
    if not text:
        flags.append('empty')
    elif not re.search(r'[א-תװ-ײ]', text):
        flags.append('script')
    if values.get('logProb', 0) < threshold:
        flags.append('lowConfidence')
    if values.get('noSpeech', 0) >= .6:
        flags.append('noSpeech')
    if values.get('compression', 0) > 2.4:
        flags.append('compression')
    if text and 'logProb' not in values:
        flags.append('missingScore')
    if prompt and len(text.split()) >= 3 and text.strip(' .,!') in prompt:
        flags.append('promptEcho')
    return {**values, 'flags': flags}


def attach_whisper(row, segments, length, config, checking=False):
    result = ' '.join(s.text.strip() for s in segments).strip()
    if config.mode == 'review':
        row.update(b=result or '[לא פוענח]', checkedLarge=True)
    else:
        row['a'] = result or '[לא פוענח]'
        why = suspect(result, length/RATE, [], config.aliases)
        if why:
            row['reason'] = why
    if any(getattr(s, 'no_speech_prob', 0) > .6 and getattr(s, 'avg_logprob', 0) < -1 for s in segments):
        row.setdefault('reason', 'ייתכן שאין דיבור ברור')
    if config.mode == 'cascade':
        threshold = DEFAULT_LOGPROB if checking else getattr(config, 'review_logprob', DEFAULT_LOGPROB)
        row['primaryQuality'] = hypothesis_quality(segments, result, config.prompt, threshold)
        if row['primaryQuality']['flags']:
            row.setdefault('reason', 'פענוח בספק לפי מדדי המנוע')
    return row


def transcribe(samples, config, context=None):
    mode = config.mode
    row, samples = prepare_row(samples, config)
    if 'a' in row:
        return row
    if row['engine'] == 'zip':
        if not hasattr(LOCAL, 'zip'):
            LOCAL.zip = load_zip(config.models, mode not in ('fast','parallel'))
        text, marks = decode_core(LOCAL.zip, samples, context, getattr(config, 'enhance', False), row)
        if marks:
            row['marks'] = marks
            row['signal'] = {'weak': sum(mark[2] for mark in marks), 'count': len(marks)}
        why = suspect(text, len(samples)/RATE, marks, config.aliases)
        if why:
            row['reason'] = why
        row['a'] = text or '[לא פוענח]'
        if mode != 'review' or not why:
            return row
    with HEAVY_LOCK:
        parts, _ = primary_model(config).transcribe(samples, **whisper_options(config))
        return attach_whisper(row, list(parts), len(samples), config)


def transcribe_batch(chunks, config):
    """Explicit clips for faster-whisper 1.2.1+. Never collapse silent slots or infer order."""
    import numpy as np
    prepared = [prepare_row(chunk, config) for chunk in chunks]
    active = [(row, pcm) for row, pcm in prepared if 'a' not in row]
    if active:
        primary_model(config)
        # Whole-second slots keep seek offsets exact. End points are in seconds, not samples.
        stride = 28
        audio = np.zeros(len(active)*stride*RATE, dtype='float32')
        clips = []
        outputs = [[] for _ in active]
        for i, (_, pcm) in enumerate(active):
            start = i*stride*RATE
            audio[start:start+len(pcm)] = pcm
            # The parser truncates seconds * RATE to int. Protect the last sample from rounding down.
            clips.append(dict(start=i*stride, end=math.nextafter((start+len(pcm))/RATE, math.inf)))
        segments, info = config.batched.transcribe(audio, clip_timestamps=clips, batch_size=config.batch_size,
                                                   vad_filter=False, **whisper_options(config))
        if info is not None and round(info.duration_after_vad*RATE) != sum(len(pcm) for _, pcm in active):
            raise ValueError('Unexpected clip duration. Check faster-whisper version.')
        for segment in segments:
            index, offset = divmod(segment.seek, stride*config.large.frames_per_second)
            if offset or not 0 <= index < len(active):
                raise ValueError('Unexpected batched model seek offset')
            outputs[index].append(segment)
        for (row, pcm), parts in zip(active, outputs):
            attach_whisper(row, parts, len(pcm), config)
    return [row for row, _ in prepared]


def connect(db):
    con = sqlite3.connect(db, timeout=60)
    con.row_factory = sqlite3.Row
    return con


SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs(
 id INTEGER PRIMARY KEY, source TEXT NOT NULL, fingerprint TEXT, state TEXT NOT NULL DEFAULT 'pending',
 batch TEXT NOT NULL, version TEXT NOT NULL DEFAULT '', position INTEGER NOT NULL DEFAULT 0, uncertain INTEGER NOT NULL DEFAULT 0,
 error TEXT, UNIQUE(source,batch,version));
CREATE INDEX IF NOT EXISTS pending ON jobs(batch,state,id);
CREATE TABLE IF NOT EXISTS chunks(job INTEGER, start INTEGER, stop INTEGER, data TEXT NOT NULL,
 PRIMARY KEY(job,start)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS seen(batch TEXT, fingerprint TEXT, job INTEGER, PRIMARY KEY(batch,fingerprint));
CREATE TABLE IF NOT EXISTS metrics(job INTEGER PRIMARY KEY, rows INTEGER, reviewed INTEGER,
 silence INTEGER, quiet INTEGER, steady INTEGER, clipping INTEGER, fallback INTEGER);
CREATE TABLE IF NOT EXISTS cascade_metrics(job INTEGER PRIMARY KEY, primarySamples INTEGER,
 checkedSamples INTEGER, silenceSamples INTEGER, pauseCuts INTEGER, limitCuts INTEGER,
 lowConfidence INTEGER, disagreements INTEGER, adopted INTEGER, emptyPrimary INTEGER, emptyCheck INTEGER);
"""


def init(con):
    con.execute('PRAGMA journal_mode=WAL')
    con.executescript(SCHEMA)
    with con:
        con.execute("UPDATE jobs SET state='pending' WHERE state='running'")


def enqueue(con, paths, batch):
    with con:
        con.executemany("INSERT OR IGNORE INTO jobs(source,batch) VALUES(?,?)", ((str(p),batch) for p in paths))


def claim(con, batch):
    with con:
        con.execute('BEGIN IMMEDIATE')
        job = con.execute("SELECT * FROM jobs WHERE batch=? AND state='pending' ORDER BY id LIMIT 1",(batch,)).fetchone()
        if job:
            con.execute("UPDATE jobs SET state='running',error=NULL WHERE id=?", (job['id'],))
        return job


def save_row(con, job_id, pos, length, row):
    return save_group(con, job_id, pos, [(length, row)])


def save_group(con, job_id, pos, group):
    """Commit all primary results before trying the first secondary decode."""
    end, uncertain, records = pos, 0, []
    for length, row in group:
        start, end = end, end+length
        row.update(t=start/RATE, stop=end/RATE)
        uncertain += int(bool(row.get('reason')))
        records.append((job_id, start, end, json.dumps(row, ensure_ascii=False)))
    with con:
        con.executemany('INSERT INTO chunks VALUES(?,?,?,?)', records)
        cur=con.execute('UPDATE jobs SET position=?,uncertain=uncertain+? WHERE id=? AND position=?',
                        (end,uncertain,job_id,pos))
        if cur.rowcount != 1:
            raise ValueError('Checkpoint mismatch')
    return end


def timestamp(samples):
    seconds, ms = divmod(round(samples*1000/RATE),1000)
    return '%02d:%02d:%02d,%03d' % (seconds//3600,seconds//60%60,seconds%60,ms)


@contextlib.contextmanager
def atomic(path):
    temp = path.with_name('.'+path.name+'.'+uuid.uuid4().hex+'.tmp')
    try:
        with temp.open('x',encoding='utf-8') as handle:
            yield handle
        os.replace(temp,path)
    finally:
        temp.unlink(missing_ok=True)


METRICS = ('rows', 'reviewed', 'silence', 'quiet', 'steady', 'clipping', 'fallback')
CASCADE_METRICS = ('primarySamples', 'checkedSamples', 'silenceSamples', 'pauseCuts', 'limitCuts',
                   'lowConfidence', 'disagreements', 'adopted', 'emptyPrimary', 'emptyCheck')


def count_cascade(counts, row, length):
    silent = 'silence' in row['acoustic']['flags']
    checked = row.get('reviewState') == 'done'
    if (row.get('reviewState') not in ('skipped','done') or checked != ('b' in row)
            or (checked and silent) or (not silent and 'primaryQuality' not in row)):
        raise ValueError('Incomplete cascade result')
    counts['silenceSamples' if silent else 'primarySamples'] += length
    counts['pauseCuts'] += row['boundary'] == 'pause'
    counts['limitCuts'] += row['boundary'] == 'limit'
    counts['lowConfidence'] += 'lowConfidence' in row.get('primaryQuality', {}).get('flags', [])
    counts['emptyPrimary'] += row['a'] == '[לא פוענח]'
    if checked:
        counts['checkedSamples'] += length
        counts['disagreements'] += row['a'] != row['b']
        counts['adopted'] += 'machineDraft' in row
        counts['emptyCheck'] += row['b'] == '[לא פוענח]'


def export(con, job, config):
    tag = f"{job['id']:08d}"
    folder = config.out / 'results' / tag[:5]
    folder.mkdir(exist_ok=True,parents=True)
    stem=tag+'-'+re.sub(r'[^\w .-]','_',Path(job['source']).stem)[:48]
    totals = dict.fromkeys(METRICS, 0)
    cascade = dict.fromkeys(CASCADE_METRICS, 0) if config.mode == 'cascade' else None
    position = con.execute('SELECT position FROM jobs WHERE id=?', (job['id'],)).fetchone()[0]
    with atomic(folder/(stem+'.json')) as js, atomic(folder/(stem+'.txt')) as txt, atomic(folder/(stem+'.srt')) as srt:
        meta={'name':Path(job['source']).name,'dict':[],'alt':('ivrit.ai '+config.check_model.title() if config.mode=='parallel' else 'ivrit.ai Large'),'mode':config.mode}
        if cascade is not None:
            meta['alt'] = 'Large · ' + ('יידיש' if config.lang == 'yi' else 'עברית')
            meta['language'] = config.lang
        meta['audioSettings'] = audio_settings(config)
        js.write(json.dumps(meta,ensure_ascii=False)[:-1]+',"rows":[')
        expected=0
        for i, block in enumerate(con.execute('SELECT * FROM chunks WHERE job=? ORDER BY start',(job['id'],)),1):
            if block['start']!=expected or block['stop']<=expected:
                raise ValueError('Non-contiguous transcript')
            expected=block['stop']
            js.write((',' if i>1 else '')+block['data'])
            row=json.loads(block['data'])
            if row.get('reviewState') in ('group', 'pending'):
                raise ValueError('Review still pending')
            if cascade is not None:
                count_cascade(cascade, row, block['stop']-block['start'])
            totals['rows'] += 1
            totals['reviewed'] += int('b' in row)
            totals['fallback'] += int(bool(row.get('contextFallback')))
            for flag in row.get('acoustic', {}).get('flags', []):
                totals[flag] += 1
            t=timestamp(block['start'])
            content=row.get('text',row['a'])
            txt.write(f"[{t[:8]}] {content}\n\n")
            srt.write(f"{i}\n{t} --> {timestamp(expected)}\n{content}\n\n")
        if not expected:
            raise ValueError('Empty audio')
        if position != expected:
            raise ValueError('Missing transcript tail')
        js.write('],"metrics":'+json.dumps(totals))
        if cascade is not None:
            js.write(',"cascadeMetrics":'+json.dumps(cascade))
            totals['cascadeMetrics'] = cascade
        js.write('}')
    return totals


def version(path):
    info=path.stat()
    return str(info.st_size)+':'+str(info.st_mtime_ns)


def scan(con,config):
    count=0
    for directory, _, files in os.walk(config.source, onerror=lambda err: print('Unreadable folder:',type(err).__name__)):
        with con:
            for file in files:
                if STOP.is_set():
                    return
                path=Path(directory)/file
                if path.suffix.lower() not in EXTENSIONS or path.is_symlink():
                    continue
                try:
                    v=version(path)
                except OSError as err:
                    print('Cannot read audio:',type(err).__name__)
                    continue
                con.execute('INSERT OR IGNORE INTO jobs(source,batch,version) VALUES(?,?,?)',(str(path),config.batch,v))
                count+=1
    print('Audio files scanned:',count,flush=True)


def review_risk(row):
    if row.get('a') in ('', '[לא פוענח]') and 'silence' not in row.get('acoustic',{}).get('flags',[]):
        return 2
    if row['a'].startswith('[') or row.get('stop',20)-row.get('t',0)<2:
        return -1
    signal=row.get('signal', {})
    return signal.get('weak',0)/max(1,signal.get('count',0)) + (0.12 if row.get('reason') else 0)


def needs_review(row):
    """Adaptive mode may select no clips or several adjacent clips."""
    flags = row.get('acoustic', {}).get('flags', [])
    if 'silence' in flags or row['a'] == '[שמע חלש או שקט]':
        return False
    # High-consequence terms can be fluent but wrong even when token scores look good.
    if re.search(r'(?<![א-ת])(?:[ובלכהמש]?(?:קיסלב|כיסלב|קיסליו|חוידש|חידש) (?:טבת|קיסלב|כיסלב|כסלו)|[ובלכהמש]?(?:קיסלב|כיסלב|קיסליו)|ש?הר(?:בה|בע|בא|ביי) (?:אומר|אמר|מספר|סיפר|מבאר|כותב|הסביר|הורה)|(?:הרב|הרבי|אדמו[״"]?ר) (?:מראש|מהראש|מרש)|(?:עבודס|אביידס|עבוידס) (?:השם|התפילה|הקודש))(?![א-ת])', row['a']):
        row.setdefault('reason', 'מונח חסידי או תאריך לבדיקה')
    if flags:
        row.setdefault('reason', 'איכות שמע לבדיקה')
    if row.get('contextFallback'):
        row.setdefault('reason', 'גבול מילים לבדיקה')
    if review_risk(row) >= .16:
        row.setdefault('reason', 'מילים בספק בזיהוי הקולי')
    return bool(row.get('reason') or row['a'] == '[לא פוענח]')


def compare_audio(chunk,config):
    chunk = condition(chunk, getattr(config, 'enhance', False))
    if max(abs(float(chunk.min())),abs(float(chunk.max()))) < .00001:
        return ''
    parts,_=config.large.transcribe(chunk,language=MODELS[config.check_model][1],beam_size=3 if config.check_model=='large' else 1,
        initial_prompt=config.prompt,temperature=0.0,condition_on_previous_text=False,
        without_timestamps=True,no_speech_threshold=None,repetition_penalty=1.02)
    return ' '.join(p.text.strip() for p in parts)[:4000]


def accept_draft(a,b):
    tokenize=lambda s: re.findall(r'[א-תA-Za-z0-9]+',s)
    x,y=tokenize(a),tokenize(b)
    if not x or not .62*len(x)<=len(y)<=1.55*len(x) or re.search(r'(.{4,32}?)\1{3,}',b):
        return False
    vocab=set(x)
    return sum(w in vocab for w in y)>=.48*len(y)


def cascade_words(text):
    import unicodedata
    flat = unicodedata.normalize('NFKD', text).translate(str.maketrans({'װ':'וו', 'ױ':'וי', 'ײ':'יי'}))
    return re.findall(r'[א-תa-zA-Z0-9]+', re.sub(r'''[\u0591-\u05bd\u05bf\u05c1\u05c2'"׳״’]''', '', flat))


def stable_terms(a, b):
    protected = set('לא שלא אין אינו אינה אל בלי אחד אחת שני שתי הרב הרבי רבי ניט נישט קיין'.split())
    keys = lambda words: [w for w in words if w in protected or any(c.isdigit() for c in w)]
    return keys(a) == keys(b)


def recovery_candidate(row):
    # Recovery is a *suggestion*. Even a confident, non-looping Large output
    # can contain errors. Never treat this as ground truth or a training label.
    qa, qb = row.get('primaryQuality', {}), row.get('reviewQuality', {})
    if 'compression' not in qa.get('flags', []) or qb.get('flags') or qb.get('logProb', -5) < -.5:
        return False
    a, b = (cascade_words(row[k]) for k in ('a', 'b'))
    loop = lambda z: any(z[i:i+n]*3 == z[i:i+3*n] for n in range(1, 5) for i in range(len(z)-3*n+1))
    return (len(a) >= 10 and .45 * len(a) <= len(b) <= 1.75 * len(a)
            and len(set(a).intersection(b)) >= 4 and loop(a) and not loop(b))


def cascade_review(con, ident, pos, row, raw, config):
    """Run only pending rows. A failed check never discards an existing primary."""
    if row['reviewState'] != 'pending' or STOP.is_set():
        return
    begin = time.monotonic()
    print(f'#{ident} | Large | {timestamp(pos)} | checking saved draft', flush=True)
    if not hasattr(config, 'checker'):
        config.checker = cascade_model(config.check_model, config.local_check_model, config.cuda)
    options = whisper_options(config, checking=True)
    if 'promptEcho' in row['primaryQuality']['flags']:
        options['initial_prompt'] = None
        row['reviewWithoutPrompt'] = True
    parts, _ = config.checker.transcribe(condition(raw, config.enhance), **options)
    alternate = {}
    attach_whisper(alternate, list(parts), len(raw), config, checking=True)
    row['reviewMs'] = round((time.monotonic() - begin) * 1000)
    doubtful = needs_review(alternate)
    row.update(b=alternate['a'], reviewState='done', reviewer=ENGINE_IDS[config.check_model],
               reviewQuality=alternate['primaryQuality'])
    if alternate.get('reason'):
        row['reviewReason'] = alternate['reason']
    # Scores from different networks are not calibrated against each other. Only
    # allow an opt-in machine draft when both word order and numerals are stable.
    words = cascade_words
    a, b = row['a'], row['b']
    overlap = difflib.SequenceMatcher(None, words(a), words(b), autojunk=False).ratio()
    row['agreement'] = round(overlap, 4)
    if (config.adopt and a != b and not a.startswith('[') and not b.startswith('[')
            and not doubtful and overlap >= .7
            and stable_terms(words(a), words(b)) and accept_draft(a, b)):
        row['text'] = row['machineDraft'] = b
    elif not doubtful and recovery_candidate(row):
        row['recoveryCandidate'] = True
        row['reason'] = 'חזרה חריגה במנוע הראשון · הקשיבו והשוו לנוסח Large'
    with con:
        con.execute('UPDATE chunks SET data=? WHERE job=? AND start=?',
                    (json.dumps(row, ensure_ascii=False), ident, pos))


def progress(config, ident, pos, length):
    with WRITE:
        config.samples += length
        if time.monotonic()-config.last > 5:
            config.last = time.monotonic()
            print(f"#{ident} | {timestamp(pos)} | {config.samples/RATE/(config.last-config.start):.1f}x total", flush=True)


def process_cascade(con, ident, config, chunks, start, pos):
    source = cascade_windows(chunks, start)
    while start < pos and not STOP.is_set():
        item = next(source, None)
        entry = con.execute('SELECT stop,data FROM chunks WHERE job=? AND start=?', (ident, start)).fetchone()
        if STOP.is_set():
            return pos
        if item is None or not entry or start+len(item[0]) != entry['stop'] or entry['stop'] > pos:
            raise ValueError('Resume boundary mismatch')
        cascade_review(con, ident, start, json.loads(entry['data']), item[0], config)
        start = entry['stop']
    while not STOP.is_set():
        group = list(itertools.islice(source, config.batch_size))
        if not group or STOP.is_set():
            break
        pcm = [chunk for chunk, _ in group]
        begin = time.monotonic()
        print(f'#{ident} | Turbo | {timestamp(pos)} | {len(pcm)} clip(s)', flush=True)
        rows = transcribe_batch(pcm, config) if config.batch_size > 1 else [transcribe(pcm[0], config)]
        elapsed_ms = round((time.monotonic() - begin) * 1000)
        for row, chunk in zip(rows, pcm):
            if len(rows) == 1:
                row['primaryMs'] = elapsed_ms
        for row, (_, boundary) in zip(rows, group, strict=True):
            row['boundary'] = boundary
            row['language'] = config.lang
            check = needs_review(row) or (getattr(config, 'check_all', False)
                                          and 'silence' not in row['acoustic']['flags'])
            row['reviewState'] = 'pending' if check else 'skipped'
        start = pos
        pos = save_group(con, ident, start, [(len(chunk), row) for chunk, row in zip(pcm, rows)])
        progress(config, ident, pos, pos-start)
        for chunk, row in zip(pcm, rows):
            cascade_review(con, ident, start, row, chunk, config)
            start += len(chunk)
    return pos


class ReviewPipeline:
    """One bounded pending comparison per source. DB commits always stay on the owner thread."""
    def __init__(self,con,job,config):
        self.con,self.job,self.cfg=con,job,config
        self.block=[]
        self.pending=None

    def settle(self):
        if not self.pending:
            return
        pos,row,future=self.pending
        text=future.result()
        self.pending=None
        row['b']=text or '[לא פוענח]'
        row['reviewState']='done'
        row['reviewer']={'large':'ctlarge', 'turbo':'ctfast', 'yi':'ctyi'}[self.cfg.check_model]
        if self.cfg.adopt and accept_draft(row['a'],text):
            row['text']=row['machineDraft']=text
        if row['b']!=row['a']:
            row.setdefault('reason','הבדלים בבדיקה הממוקדת')
        self.write(pos,row)

    def write(self,pos,row):
        with self.con:
            self.con.execute('UPDATE chunks SET data=? WHERE job=? AND start=?',
                (json.dumps(row,ensure_ascii=False),self.job,pos))

    def submit(self):
        if not self.block:
            return
        self.settle()
        if STOP.is_set():
            return
        best=max(self.block,key=lambda x:review_risk(x[1]))
        with self.con:
            for item in self.block:
                pos,row,_=item
                row['reviewState']='pending' if item is best and review_risk(row)>=0 else 'skipped'
                self.con.execute('UPDATE chunks SET data=? WHERE job=? AND start=?',
                    (json.dumps(row,ensure_ascii=False),self.job,pos))
        self.block=[]
        pos,row,samples=best
        if row['reviewState']=='pending':
            self.pending=pos,row,self.cfg.executor.submit(compare_audio,samples,self.cfg)

    def push(self,pos,row,chunk):
        if getattr(self.cfg, 'adaptive', False) and row.get('reviewState') != 'pending':
            row['reviewState'] = 'pending' if needs_review(row) else 'skipped'
            self.write(pos, row)
            if row['reviewState'] == 'skipped':
                return
        if row.get('reviewState')=='pending':
            self.settle()
            if not STOP.is_set():
                self.pending=pos,row,self.cfg.executor.submit(compare_audio,chunk,self.cfg)
            return
        self.block.append((pos,row,chunk))
        if len(self.block)>=self.cfg.every:
            self.submit()

    def finish(self):
        self.submit()
        self.settle()
        if not STOP.is_set():
            with self.con:
                self.con.execute("""UPDATE jobs SET uncertain=(SELECT count(*) FROM chunks
                    WHERE job=? AND json_extract(data,'$.reason') IS NOT NULL) WHERE id=?""",(self.job,self.job))


def primary_rows(chunks, start, position, config):
    margin = getattr(config, 'overlap_ms', 0)*16
    if margin:
        source = with_context(chunks, start, margin)
    else:
        source = ((chunk, None) for chunk in windows(chunks, start))
    size = getattr(config, 'batch_size', 1)
    if size > 1:
        # Only direct CT2 runs batch. New rows commit individually after a successful pass.
        while not STOP.is_set():
            group = [chunk for chunk, _ in itertools.islice(source, size)]
            if not group or STOP.is_set():
                return
            yield from zip(group, transcribe_batch(group, config), strict=True)
        return
    for chunk, context in source:
        if STOP.is_set():
            return
        row = transcribe(chunk, config, context) if start >= position else None
        yield chunk, row
        start += len(chunk)


def process(con,job,config):
    path=Path(job['source'])
    ident=job['id']
    if version(path)!=job['version']:
        raise ValueError('File changed or replaced')
    # Full content hashes keep renamed copies from being decoded twice.
    fingerprint=digest(path)
    if job['fingerprint'] and job['fingerprint']!=fingerprint:
        raise ValueError('File changed after checkpoint')
    with con:
        con.execute('INSERT OR IGNORE INTO seen VALUES(?,?,?)',(config.batch,fingerprint,ident))
        owner=con.execute('SELECT job FROM seen WHERE batch=? AND fingerprint=?',(config.batch,fingerprint)).fetchone()[0]
        con.execute('UPDATE jobs SET fingerprint=? WHERE id=?',(fingerprint,ident))
        if owner!=ident:
            con.execute("UPDATE jobs SET state='duplicate',error=? WHERE id=?",(str(owner),ident))
            return
    pos=job['position']
    lane=ReviewPipeline(con,ident,config) if config.mode=='parallel' else None
    start=pos
    if config.mode == 'cascade' and pos:
        # A complete batch commits before review. The next batch can only start
        # after settling this one. Never parse all previous row JSON on resume.
        tail = con.execute('''SELECT start,data FROM chunks WHERE job=?
                              ORDER BY start DESC LIMIT ?''',(ident, config.batch_size))
        for row in tail:
            if json.loads(row['data']).get('reviewState') == 'pending':
                start = row['start']
    elif lane and pos:
        pending=con.execute('''SELECT min(start) FROM chunks WHERE job=?
                   AND json_extract(data,'$.reviewState') IN ('pending','group')''',(ident,)).fetchone()[0]
        if pending is not None:
            start=pending
    chunks = read_pcm(path, getattr(config, 'channel', 'mix'))
    if config.mode == 'cascade':
        pos = process_cascade(con, ident, config, chunks, start, pos)
        rows = ()
    else:
        rows = primary_rows(chunks, start, pos, config)
    for chunk, row in rows:
        if STOP.is_set():
            return
        if start<pos:
            entry=con.execute('SELECT stop,data FROM chunks WHERE job=? AND start=?',(ident,start)).fetchone()
            if not entry or start+len(chunk)!=entry['stop']:
                raise ValueError('Resume boundary mismatch')
            row=json.loads(entry['data'])
            if row.get('reviewState') in ('pending','group'):
                lane.push(start,row,chunk)
            start+=len(chunk)
            continue
        if lane:
            row['reviewState']='group'
        pos=save_row(con,ident,pos,len(chunk),row)
        if lane:
            lane.push(start,row,chunk)
        start=pos
        progress(config, ident, pos, len(chunk))
    if lane:
        lane.finish()
    if STOP.is_set():
        return
    if version(path)!=job['version']:
        raise ValueError('File changed while decoding')
    totals = export(con, job, config)
    with con:
        if config.mode == 'cascade':
            cascade = totals.pop('cascadeMetrics')
            con.execute('INSERT OR REPLACE INTO cascade_metrics VALUES(?,?,?,?,?,?,?,?,?,?,?)',
                        (ident, *cascade.values()))
        con.execute('INSERT OR REPLACE INTO metrics VALUES(?,?,?,?,?,?,?,?)', (ident, *totals.values()))
        con.execute("UPDATE jobs SET state='done' WHERE id=?",(ident,))
    print(f"#{ident} saved | {timestamp(pos)}",flush=True)


def worker(config):
    with contextlib.closing(connect(config.db)) as con:
        while not STOP.is_set():
            job=claim(con,config.batch)
            if not job:
                return
            try:
                process(con,job,config)
            except (sqlite3.Error,MemoryError):
                STOP.set()
                raise
            except Exception as e:
                reason=type(e).__name__+' '+str(e)[:220]
                with con:
                    con.execute("UPDATE jobs SET state='error',error=? WHERE id=?",(reason,job['id']))
                print('Failed:',job['id'],type(e).__name__,'| See local attention.jsonl',flush=True)
            finally:
                with con:
                    con.execute("UPDATE jobs SET state='pending' WHERE id=? AND state='running'",(job['id'],))


def summary(con,config):
    counts={}
    samples=uncertain=0
    for state,n,duration,doubts in con.execute(
        'SELECT state,count(*),sum(position),sum(uncertain) FROM jobs WHERE batch=? GROUP BY state',(config.batch,)):
        counts[state]=n
        samples+=duration
        uncertain+=doubts
    elapsed=time.monotonic()-config.start
    fields = ','.join('coalesce(sum(m.'+key+'),0)' for key in METRICS)
    totals = con.execute('SELECT '+fields+' FROM jobs j JOIN metrics m ON m.job=j.id WHERE j.batch=?',
                         (config.batch,)).fetchone()
    result = dict(format='kol-status-1',counts=counts,hours=samples/RATE/3600,review=uncertain,
                completedMetrics=dict(zip(METRICS, totals)), audioSettings=audio_settings(config),
                seconds=config.samples/RATE,elapsed=elapsed,mode=config.mode,speed=config.samples/RATE/max(.01,elapsed))
    if config.mode == 'cascade':
        fields = ','.join('coalesce(sum(m.'+key+'),0)' for key in CASCADE_METRICS)
        counts = con.execute('SELECT '+fields+' FROM jobs j JOIN cascade_metrics m ON m.job=j.id WHERE j.batch=?',
                             (config.batch,)).fetchone()
        result['cascadeMetrics'] = dict(zip(CASCADE_METRICS, counts))
    return result


def report(con,config):
    info=summary(con,config)
    with atomic(config.out/'status.json') as f:
        json.dump(info,f)
    print('Queue:',info['counts'],'| audio hours: %.3f | current run %.2fx' % (info['hours'],info['speed']),flush=True)
    return info


@contextlib.contextmanager
def exclusive(folder):
    # OS locks are released even if the process is killed.
    with (folder/'archive.lock').open('a+b') as lock:
        if os.name=='nt':
            import msvcrt
            if not lock.tell():
                lock.write(b'0')
                lock.flush()
            lock.seek(0)
            msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield


def audio_settings(config):
    settings = dict(channel=getattr(config, 'channel', 'mix'), enhance=getattr(config, 'enhance', False),
                overlapMs=getattr(config, 'overlap_ms', 0), adaptive=getattr(config, 'adaptive', False),
                batchSize=getattr(config, 'batch_size', 1))
    if config.mode == 'cascade':
        settings.update(language=config.lang, primary=CASCADE[config.lang][0], checker=config.check_model,
                        adaptive=not getattr(config, 'check_all', False), adopt=config.adopt, segmentation='pauses-1',
                        reviewBeam=getattr(config, 'review_beam', None) or 5,
                        reviewLogProb=getattr(config, 'review_logprob', DEFAULT_LOGPROB))
    return settings


def main():
    parser=argparse.ArgumentParser(description='Kol | local archive transcription')
    parser.add_argument('source',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--mode',choices=['fast','beam','review','parallel','cascade',*MODELS],default='fast')
    parser.add_argument('--language',choices=tuple(CASCADE), help='cascade only: Hebrew (he, default) or Yiddish (yi)')
    parser.add_argument('--workers',type=int,choices=range(1,9),default=2)
    parser.add_argument('--cuda',action='store_true')
    parser.add_argument('--channel', choices=['mix', 'auto', 'left', 'right'], default='mix',
                        help='Stereo only. auto avoids phase cancellation and dead channels')
    parser.add_argument('--enhance', action='store_true', help='Reduce rumble and apply bounded local gain')
    parser.add_argument('--overlap-ms', type=int, default=0, metavar='0..1000',
                        help='Add speech context on both sides of Zipformer windows')
    parser.add_argument('--adaptive', action='store_true', help='Compare risky rows instead of fixed groups in parallel mode')
    parser.add_argument('--batch-size', type=int, default=1, choices=range(1,17),
                        help='Simultaneous direct or cascade primary clips (faster-whisper 1.2.1)')
    parser.add_argument('--check-model',choices=['turbo','large','yi'])
    parser.add_argument('--every',type=int,choices=[1,2,4,8],help='Comparison group size for parallel mode, default 4')
    parser.add_argument('--review-logprob',type=float,metavar='-5..0',
                        help='cascade: recheck Turbo below this log probability (default -0.75)')
    parser.add_argument('--review-beam',type=int,choices=[1,3,5],help='cascade: number of Large search paths (default 5)')
    parser.add_argument('--check-all',action='store_true',help='cascade: send all non-silent clips to the local Large checker')
    parser.add_argument('--adopt',action='store_true',help='Allow similar alternatives as machine drafts in parallel or cascade')
    parser.add_argument('--local-model',type=Path,help='Existing local CT2 folder')
    parser.add_argument('--local-check-model',type=Path,help='Existing local Large CT2 folder for cascade checks')
    parser.add_argument('--retry',action='store_true')
    parser.add_argument('--scan-only',action='store_true')
    parser.add_argument('--dictionary',type=Path,help='Kol shared dictionary JSON')
    parser.add_argument('--models',type=Path,default=Path.home()/'.kol-archive'/'zipformer')
    args=sys.argv[1:]
    if '--choose' in args:
        from tkinter import Tk, filedialog
        root=Tk()
        root.withdraw()
        try:
            source=filedialog.askdirectory(title='בחירת תיקיית הקלטות',mustexist=True)
            if not source:
                return
            output=filedialog.askdirectory(title='תיקיית פלט נפרדת או תיקיית עבודה להמשך')
            if not output:
                return
            args.remove('--choose')
            args.extend([source,output])
        finally:
            root.destroy()
    c=parser.parse_args(args)
    if c.mode == 'cascade':
        if c.check_model or c.every:
            parser.error('cascade always checks adaptively with Large. Use --language he or yi')
        if c.review_logprob is None:
            c.review_logprob = DEFAULT_LOGPROB
        if not -5 <= c.review_logprob <= 0:
            parser.error('--review-logprob must be between -5 and 0')
        c.lang = c.language or 'he'
        c.check_model = CASCADE[c.lang][1]
        if bool(c.local_model) != bool(c.local_check_model):
            parser.error('Local cascade requires both --local-model and --local-check-model')
    elif c.local_check_model or c.language or c.review_logprob is not None or c.check_all or c.review_beam:
        parser.error('--language, --review-beam, --check-all, --review-logprob and --local-check-model require --mode cascade')
    else:
        c.check_model = c.check_model or 'turbo'
    c.every = c.every or 4
    if c.adaptive and c.mode != 'parallel':
        parser.error('--adaptive requires --mode parallel')
    if not 0 <= c.overlap_ms <= 1000 or (c.overlap_ms and (c.mode in MODELS or c.mode == 'cascade')):
        parser.error('--overlap-ms requires 0..1000 and a Zipformer primary')
    if c.batch_size > 1 and c.mode not in MODELS and c.mode != 'cascade':
        parser.error('--batch-size > 1 requires --mode large, turbo, yi, yi-large or cascade')
    c.source,c.out=c.source.resolve(),c.out.resolve()
    if not c.source.is_dir() or c.out.is_relative_to(c.source):
        parser.error('Choose a source directory and a dedicated output directory outside the source.')
    c.out.mkdir(parents=True,exist_ok=True)
    c.db=c.out/'archive.sqlite3'
    if not c.db.exists() and any(c.out.iterdir()):
        parser.error('Choose an empty output folder or the original archive output.')
    yiddish = (c.mode in ('yi', 'yi-large') or (c.mode == 'parallel' and c.check_model == 'yi')
               or (c.mode == 'cascade' and c.lang == 'yi'))
    c.prompt='אַ חסידישע פאַרברענגען. דער רבי.' if yiddish else 'התוועדות חסידית. הרבי, חסידות, מאמר, שיחה.'
    c.aliases=['חסידס','שיחס','ספירס','שחרס','יחידס','התוועדוס','ליקוטי סיכס','פרשס']
    if c.dictionary:
        data=json.loads(c.dictionary.read_text(encoding='utf-8-sig'))
        if data.get('format')!='kol-dictionary-1' or data.get('proposed'):
            parser.error('Use a Kol shared dictionary export')
        pairs=data['terms'][:2000]
        c.aliases.extend(a for a,b in pairs if a and len(a)<100)
        c.prompt+=' '+', '.join(b for a,b in pairs)[:240]
    settings=[1,str(c.source),c.mode,c.aliases,c.prompt]
    if c.mode=='parallel':
        settings.extend(['adaptive-2' if c.adaptive else c.every,c.check_model,c.adopt])
    if c.mode == 'cascade':
        settings.extend(['cascade-2', c.cuda])
    if c.mode == 'cascade' or c.channel != 'mix' or c.enhance or c.overlap_ms or c.adaptive or c.batch_size > 1:
        settings.append(audio_settings(c))
    if c.local_check_model:
        for folder in (c.local_model, c.local_check_model):
            if not all((folder/name).is_file() for name in ('model.bin', 'config.json', 'tokenizer.json')):
                parser.error('Local cascade needs model.bin, config.json and tokenizer.json in each CT2 folder')
            settings.append([str(folder.resolve()), [(p.name,version(p)) for p in sorted(folder.iterdir())
                                                     if p.is_file() and p.suffix in ('.bin','.json','.txt')]])
    if c.local_model:
        if not (c.local_model/'model.bin').is_file():
            parser.error('Missing model.bin in local model folder')
        settings.append(str(c.local_model.resolve()))
    c.batch=hashlib.sha256(json.dumps(settings).encode()).hexdigest()
    c.start=c.last=time.monotonic()
    c.samples=0
    signal.signal(signal.SIGINT,lambda *args:STOP.set())
    with exclusive(c.out), contextlib.closing(connect(c.db)) as con:
        init(con)
        scan(con,c)
        if c.retry:
            with con:
                con.execute("UPDATE jobs SET state='pending' WHERE batch=? AND state='error'",(c.batch,))
        if not report(con,c)['counts'].get('pending') or c.scan_only or STOP.is_set():
            return
        if c.mode in ('fast','beam','review','parallel'):
            prepare(c.models)
        if c.mode not in ('fast','beam','cascade'):
            name = c.check_model if c.mode=='parallel' else 'large' if c.mode=='review' else c.mode
            c.lang=MODELS[name][1]
            c.large=load_whisper(name, c.local_model, c.cuda)
            if c.batch_size > 1:
                from faster_whisper import BatchedInferencePipeline
                c.batched = BatchedInferencePipeline(model=c.large)
        workers=c.workers if c.mode in ('fast','beam','review','parallel') else 1
        with ThreadPoolExecutor(max_workers=1) as c.executor, ThreadPoolExecutor(max_workers=workers) as pool:
            futures=[pool.submit(worker,c) for _ in range(workers)]
            while any(not f.done() for f in futures):
                time.sleep(.25)
                if time.monotonic()-getattr(c,'last_report',c.start)>15:
                    c.last_report=time.monotonic()
                    report(con,c)
            for f in futures:
                f.result()
        info=report(con,c)
        with atomic(c.out/'attention.jsonl') as file:
            for row in con.execute("SELECT id,source,state,error FROM jobs WHERE batch=? AND state IN ('error','duplicate')",(c.batch,)):
                file.write(json.dumps(dict(row),ensure_ascii=False)+'\n')
        if info['counts'].get('error'):
            sys.exit(2)


if __name__=='__main__':
    main()
