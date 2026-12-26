"""Kol archive runner. No cloud APIs, webserver or uploads. Python 3.10+."""
import argparse
import contextlib
import hashlib
import json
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
          'yi': ('yi-whisper-large-v3-turbo-ct2', 'yi')}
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


def read_pcm(path):
    import av
    with av.open(str(path)) as container:
        if not container.streams.audio:
            raise ValueError('No audio stream')
        resampler = av.AudioResampler(format='flt', layout='mono', rate=RATE)
        for frame in container.decode(audio=0):
            if STOP.is_set():
                return
            for block in resampler.resample(frame):
                yield block.to_ndarray().reshape(-1)
        for block in resampler.resample(None):
            yield block.to_ndarray().reshape(-1)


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


def transcribe(samples, config):
    import numpy as np
    mode = config.mode
    primary = 'zip' if mode in ('fast', 'beam', 'review', 'parallel') else 'ct'+mode
    row = {'engine': primary}
    if not np.isfinite(samples).all():
        raise ValueError('Invalid PCM')
    peak = float(np.max(np.abs(samples)))
    if peak < .00001:
        return dict(row, a='[שמע חלש או שקט]', reason='שמע חלש או שקט')
    if peak < .22:
        samples *= min(12, .65/peak)
    if primary == 'zip':
        if not hasattr(LOCAL, 'zip'):
            LOCAL.zip = load_zip(config.models, mode not in ('fast','parallel'))
        text, marks = zip_decode(LOCAL.zip, samples)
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
        parts, _ = config.large.transcribe(samples, language=config.lang, beam_size=1 if mode=='turbo' else 5,
                                           temperature=0.0, condition_on_previous_text=False,
                                           initial_prompt=config.prompt or None,without_timestamps=True,
                                           no_speech_threshold=None,repetition_penalty=1.02)
        result = ' '.join(x.text.strip() for x in parts)
    if mode == 'review':
        row.update(b=result or '[לא פוענח]', checkedLarge=True)
    else:
        row.update(a=result or '[לא פוענח]')
        why = suspect(result, len(samples)/RATE, [], config.aliases)
        if why:
            row['reason'] = why
    return row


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
    end = pos+length
    row.update(t=pos/RATE, stop=end/RATE)
    with con:
        con.execute('INSERT INTO chunks VALUES(?,?,?,?)',(job_id,pos,end,json.dumps(row,ensure_ascii=False)))
        cur=con.execute('UPDATE jobs SET position=?,uncertain=uncertain+? WHERE id=? AND position=?',
                        (end,int(bool(row.get('reason'))),job_id,pos))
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


def export(con, job, config):
    tag = f"{job['id']:08d}"
    folder = config.out / 'results' / tag[:5]
    folder.mkdir(exist_ok=True,parents=True)
    stem=tag+'-'+re.sub(r'[^\w .-]','_',Path(job['source']).stem)[:48]
    with atomic(folder/(stem+'.json')) as js, atomic(folder/(stem+'.txt')) as txt, atomic(folder/(stem+'.srt')) as srt:
        meta={'name':Path(job['source']).name,'dict':[],'alt':('ivrit.ai '+config.check_model.title() if config.mode=='parallel' else 'ivrit.ai Large'),'mode':config.mode}
        js.write(json.dumps(meta,ensure_ascii=False)[:-1]+',"rows":[')
        expected=0
        for i, block in enumerate(con.execute('SELECT * FROM chunks WHERE job=? ORDER BY start',(job['id'],)),1):
            if block['start']!=expected or block['stop']<=expected:
                raise ValueError('Non-contiguous transcript')
            expected=block['stop']
            js.write((',' if i>1 else '')+block['data'])
            row=json.loads(block['data'])
            t=timestamp(block['start'])
            content=row.get('text',row['a'])
            txt.write(f"[{t[:8]}] {content}\n\n")
            srt.write(f"{i}\n{t} --> {timestamp(expected)}\n{content}\n\n")
        if not expected:
            raise ValueError('Empty audio')
        js.write(']}')


def version(path):
    info=path.stat()
    return str(info.st_size)+':'+str(info.st_mtime_ns)


def scan(con,config):
    count=0
    for directory, _, files in os.walk(config.source, onerror=lambda err: print('Unreadable folder:',err.filename)):
        with con:
            for file in files:
                if STOP.is_set():
                    return
                path=Path(directory)/file
                if path.suffix.lower() not in EXTENSIONS or path.is_symlink():
                    continue
                try:
                    v=version(path)
                except OSError:
                    print('Cannot read:',path)
                    continue
                con.execute('INSERT OR IGNORE INTO jobs(source,batch,version) VALUES(?,?,?)',(str(path),config.batch,v))
                count+=1
    print('Audio files scanned:',count,flush=True)


def review_risk(row):
    if row['a'].startswith('[') or row.get('stop',20)-row.get('t',0)<2:
        return -1
    signal=row.get('signal', {})
    return signal.get('weak',0)/max(1,signal.get('count',0)) + (0.12 if row.get('reason') else 0)


def compare_audio(chunk,config):
    import numpy as np
    if max(abs(float(chunk.min())),abs(float(chunk.max()))) < .001:
        return ''
    parts,_=config.large.transcribe(chunk,language='he',beam_size=3 if config.check_model=='large' else 1,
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
        row['reviewer']='ctlarge' if self.cfg.check_model=='large' else 'ctfast'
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
    if lane and pos:
        pending=con.execute('''SELECT min(start) FROM chunks WHERE job=?
                   AND json_extract(data,'$.reviewState') IN ('pending','group')''',(ident,)).fetchone()[0]
        if pending is not None:
            start=pending
    for chunk in windows(read_pcm(path),start):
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
        row=transcribe(chunk,config)
        if lane:
            row['reviewState']='group'
        pos=save_row(con,ident,pos,len(chunk),row)
        if lane:
            lane.push(start,row,chunk)
        start=pos
        with WRITE:
            config.samples+=len(chunk)
            if time.monotonic()-config.last>5:
                config.last=time.monotonic()
                print(f"#{ident} | {timestamp(pos)} | {config.samples/RATE/(config.last-config.start):.1f}x total",flush=True)
    if lane:
        lane.finish()
    if STOP.is_set():
        return
    if version(path)!=job['version']:
        raise ValueError('File changed while decoding')
    export(con,job,config)
    with con:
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
                print('Failed:',job['id'],reason,flush=True)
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
    return dict(format='kol-status-1',counts=counts,hours=samples/RATE/3600,review=uncertain,
                seconds=config.samples/RATE,elapsed=elapsed,mode=config.mode,speed=config.samples/RATE/max(.01,elapsed))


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


def main():
    parser=argparse.ArgumentParser(description='Kol | local archive transcription')
    parser.add_argument('source',type=Path)
    parser.add_argument('out',type=Path)
    parser.add_argument('--mode',choices=['fast','beam','review','parallel','large','turbo','yi'],default='fast')
    parser.add_argument('--workers',type=int,choices=range(1,9),default=2)
    parser.add_argument('--cuda',action='store_true')
    parser.add_argument('--check-model',choices=['turbo','large'],default='turbo')
    parser.add_argument('--every',type=int,choices=[1,2,4,8],default=4)
    parser.add_argument('--adopt',action='store_true')
    parser.add_argument('--local-model',type=Path,help='Existing local CT2 folder')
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
    c.source,c.out=c.source.resolve(),c.out.resolve()
    if not c.source.is_dir() or c.out.is_relative_to(c.source):
        parser.error('Choose a source directory and a dedicated output directory outside the source.')
    c.out.mkdir(parents=True,exist_ok=True)
    c.db=c.out/'archive.sqlite3'
    if not c.db.exists() and any(c.out.iterdir()):
        parser.error('Choose an empty output folder or the original archive output.')
    c.prompt='התוועדות חסידית. הרבי, חסידות, מאמר, שיחה.' if c.mode!='yi' else 'אַ חסידישע פאַרברענגען. דער רבי.'
    c.aliases=['חסידס','שיחס','ספירס','שחרס','יחידס','התוועדוס','ליקוטי סיכס','פרשס']
    if c.dictionary:
        data=json.loads(c.dictionary.read_text(encoding='utf-8-sig'))
        if data.get('format')!='kol-dictionary-1':
            parser.error('Use a Kol shared dictionary export')
        pairs=data['terms'][:2000]
        c.aliases.extend(a for a,b in pairs if a and len(a)<100)
        c.prompt+=' '+', '.join(b for a,b in pairs)[:240]
    settings=[1,str(c.source),c.mode,c.aliases,c.prompt]
    if c.mode=='parallel':
        settings.extend([c.every,c.check_model,c.adopt])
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
        if c.mode not in ('fast','beam'):
            from faster_whisper import WhisperModel
            model,c.lang=MODELS[c.check_model if c.mode=='parallel' else 'large' if c.mode=='review' else c.mode]
            c.large=WhisperModel(str(c.local_model) if c.local_model else 'ivrit-ai/'+model,device='cuda' if c.cuda else 'cpu',
                                 compute_type='float16' if c.cuda else 'int8',cpu_threads=4)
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
