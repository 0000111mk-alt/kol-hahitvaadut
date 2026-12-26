"""Run without keys, paid services, external traffic or recordings."""
import http.client
import io
import threading
import unittest
import wave
from unittest.mock import patch
import kol_bridge as bridge


class TestBridge(unittest.TestCase):
    def setUp(self):
        self.server = bridge.ThreadingHTTPServer(('127.0.0.1', 0), bridge.Bridge)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.headers = {'Host': bridge.HOST, 'Origin': bridge.ORIGIN, 'X-Kol': bridge.pin}
        stream = io.BytesIO()
        with wave.open(stream, 'wb') as wav:
            wav.setparams((1, 2, 16000, 0, 'NONE', ''))
            wav.writeframes(bytes(32000))
        self.audio = stream.getvalue()

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def post(self, path, data=b'', **headers):
        c = http.client.HTTPConnection(*self.server.server_address)
        c.request('POST', path, data, {**self.headers, **headers})
        response = c.getresponse()
        response.read()
        c.close()
        return response.status

    def test_permissions(self):
        self.assertEqual(self.post('/status'), 200)
        self.assertEqual(self.post('/status', Origin='https://example.org'), 403)
        self.assertEqual(self.post('/status', **{'X-Kol': 'invalid'}), 403)
        self.assertEqual(self.post('/status', Host='example.org'), 403)
        with patch.object(bridge, 'cloud') as remote:
            for name in bridge.CLOUD:
                self.assertEqual(self.post('/'+name, self.audio), 403)
            self.assertEqual(self.post('/ctlarge', **{'Content-Length': '992044'}), 413)
            self.assertEqual(self.post('/ctlarge', bytes(55)), 503)
            with patch.object(bridge, 'local', return_value='sample') as local:
                self.assertEqual(self.post('/ctlarge', self.audio), 200)
                local.assert_called_once_with('ctlarge', bytes(32000), '')
            remote.assert_not_called()

    def test_multipart(self):
        for name, (provider, url, model) in bridge.CLOUD.items():
            with patch.object(bridge, 'provider', provider), patch.object(bridge, 'key', 'example'), \
                    patch('urllib.request.build_opener') as mock:
                send = mock.return_value.open
                send.return_value = io.BytesIO(b'{"text":"ok"}')
                self.assertEqual(bridge.cloud(name, self.audio), 'ok')
                request = send.call_args.args[0]
                self.assertEqual(request.full_url, url)
                self.assertIn(model.encode(), request.data)
                self.assertIn(self.audio, request.data)
                self.assertNotIn(b'example', request.data)
                send.assert_called_once()


if __name__ == '__main__':
    unittest.main()
