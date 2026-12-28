"""Local, single-user ASR bridge for Kol. Run with Python 3.10+."""
import getpass
import io
import json
import secrets
import threading
import urllib.parse
import urllib.request
import urllib.error
import wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = '127.0.0.1:18761'
ORIGIN = 'https://0000111mk-alt.github.io'
LOCAL = {'ctfast': ('whisper-large-v3-turbo-ct2', 'he', 1),
         'ctlarge': ('whisper-large-v3-ct2', 'he', 3),
         'ctyifull': ('yi-whisper-large-v3-ct2', 'yi', 3),
         'ctyi': ('yi-whisper-large-v3-turbo-ct2', 'yi', 5)}
CLOUD = {
    'gpt': ('OpenAI', 'https://api.openai.com/v1/audio/transcriptions', 'gpt-transcribe'),
    'scribe': ('ElevenLabs', 'https://api.elevenlabs.io/v1/speech-to-text', 'scribe_v3'),
    'groq': ('Groq', 'https://api.groq.com/openai/v1/audio/transcriptions', 'whisper-large-v3-turbo'),
    'groqfull': ('Groq', 'https://api.groq.com/openai/v1/audio/transcriptions', 'whisper-large-v3')}
lock = threading.Lock()
zip_lock = threading.Lock()
zipper = None


def fast_local(frames):
    global zipper
    import numpy as np
    import kol_archive as archive
    if zipper is None:
        folder=archive.Path.home()/'.kol-archive'/'zipformer'
        archive.prepare(folder)
        zipper=archive.load_zip(folder,False)
    data=np.frombuffer(frames,dtype='<i2').astype('float32')/32768
    peak=float(np.max(np.abs(data)))
    if peak<.001:
        return {'text':'[שמע חלש או שקט]'}
    if peak<.22:
        data*=min(12,.65/peak)
    text,marks=archive.zip_decode(zipper,data)
    return {'text':text or '[לא פוענח]','marks':marks,
            'signal':{'weak':sum(x[2] for x in marks),'count':len(marks)}}


pin, provider, key = secrets.token_urlsafe(18), '', ''
device, loaded, engine = 'cpu', '', None


def local(name, frames, hints):
    global loaded, engine
    import numpy as np
    from faster_whisper import WhisperModel
    repo, language, beam = LOCAL[name]
    if loaded != name:
        engine, loaded = None, ''
        engine = WhisperModel('ivrit-ai/' + repo, device=device, cpu_threads=4,
                              compute_type='int8' if device == 'cpu' else 'float16')
        loaded = name
    samples = np.frombuffer(frames, dtype='<i2').astype(np.float32) / 32768
    if np.max(np.abs(samples)) < .001:
        return '[שמע חלש או שקט]'
    parts, _ = engine.transcribe(samples, language=language, beam_size=beam,
                                 initial_prompt=hints or None, temperature=0.0,
                                 without_timestamps=True, no_speech_threshold=None,
                                 repetition_penalty=1.02,
                                 condition_on_previous_text=False)
    return ' '.join(s.text.strip() for s in parts)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def cloud(name, wav):
    vendor, endpoint, model = CLOUD[name]
    if not key or vendor != provider:
        raise PermissionError()
    boundary = secrets.token_hex(20)
    headers = {'Content-Type': 'multipart/form-data; boundary=' + boundary}
    if name == 'scribe':
        headers['xi-api-key'] = key
        fields = {'model_id': model, 'tag_audio_events': 'false'}
    else:
        headers['Authorization'] = 'Bearer ' + key
        fields = {'model': model}
        if name == 'gpt':
            fields['prompt'] = 'Hebrew and Yiddish Hasidic speech. Preserve the original language.'
    part = '--' + boundary + '\r\nContent-Disposition: form-data; name='
    body = ''.join(f'{part}"{k}"\r\n\r\n{v}\r\n' for k, v in fields.items())
    body += part + '"file"; filename="clip.wav"\r\nContent-Type: audio/wav\r\n\r\n'
    data = body.encode() + wav + ('\r\n--' + boundary + '--\r\n').encode()
    request = urllib.request.Request(endpoint, data, headers)
    with urllib.request.build_opener(NoRedirect()).open(request, timeout=100) as reply:
        return json.loads(reply.read(2000000))['text']


class Bridge(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def allowed(self):
        return self.headers.get('Host') == HOST and self.headers.get('Origin') == ORIGIN

    def respond(self, code, **result):
        self.send_response(code)
        if self.allowed():
            self.send_header('Access-Control-Allow-Origin', ORIGIN)
            self.send_header('Access-Control-Allow-Private-Network', 'true')
            self.send_header('Access-Control-Allow-Methods', 'POST')
            self.send_header('Access-Control-Allow-Headers', 'X-Kol,Content-Type,X-Terms')
        self.send_header('Cache-Control', 'no-store')
        self.send_header('Content-Type', 'application/json')
        self.end_headers()
        self.wfile.write(json.dumps(result).encode())

    def do_OPTIONS(self):
        self.respond(200 if self.allowed() else 403)

    def do_POST(self):
        self.connection.settimeout(20)
        if not self.allowed() or not secrets.compare_digest(self.headers.get('X-Kol', '').encode(), pin.encode()):
            return self.respond(403)
        if self.path == '/status':
            return self.respond(200, provider=provider, device=device)
        name = self.path[1:]
        if name!='ctzip' and name not in LOCAL and (name not in CLOUD or CLOUD[name][0] != provider):
            return self.respond(403)
        size = self.headers.get('Content-Length', '')
        if not size.isdigit() or len(size) > 7 or not 44 < int(size) <= 44+32000*30:
            return self.respond(413)
        guard = zip_lock if name=='ctzip' else lock
        if not guard.acquire(False):
            return self.respond(409)
        try:
            wav = self.rfile.read(int(size))
            with wave.open(io.BytesIO(wav)) as reader:
                if reader.getparams()[:3] != (1, 2, 16000):
                    return self.respond(400)
                frames = reader.readframes(480000)
            if not frames or len(frames)+44 != len(wav) or len(wav) != int(size):
                return self.respond(400)
            if name=='ctzip':
                result=fast_local(frames)
                return self.respond(200,**result)
            if name in LOCAL:
                hints = urllib.parse.unquote(self.headers.get('X-Terms', ''))[:300]
                answer = local(name, frames, hints)
            else:
                answer = cloud(name, wav)
            return self.respond(200, text=answer.strip()[:4000] or '[לא פוענח]')
        except ImportError:
            self.respond(424)
        except urllib.error.HTTPError as exc:
            self.respond(502, upstream=exc.code)
        except Exception:
            self.respond(503)
        finally:
            guard.release()


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--cuda', action='store_true')
    parser.add_argument('--api', choices=['OpenAI', 'ElevenLabs', 'Groq'])
    options = parser.parse_args()
    device = 'cuda' if options.cuda else 'cpu'
    if options.api:
        key = getpass.getpass(options.api + ' API key (hidden): ').strip()
        if not key:
            raise SystemExit('Missing key')
        provider = options.api
    print('Kol |', device, '|', provider or 'Local only', '| Ctrl+C to stop')
    with ThreadingHTTPServer(('127.0.0.1', 18761), Bridge) as server:
        print('Pairing code:', pin, flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
