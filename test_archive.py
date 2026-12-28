"""Offline tests. Signal tests use generated arrays if the optional packages are installed."""
import contextlib
from concurrent.futures import ThreadPoolExecutor
import importlib.util
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import kol_archive as archive

if importlib.util.find_spec('numpy'):
    import numpy as np
else:
    np = None


class ArchiveTests(unittest.TestCase):
    def setUp(self):
        root = TemporaryDirectory()
        self.addCleanup(root.cleanup)
        path = Path(root.name)
        self.db = path/'test.db'
        self.con = archive.connect(self.db)
        self.addCleanup(self.con.close)
        archive.init(self.con)
        self.settings = SimpleNamespace(out=path, batch='test', samples=0, mode='fast',
                                        start=archive.time.monotonic(),last=archive.time.monotonic())
        archive.STOP.clear()

    def test_volume(self):
        archive.enqueue(self.con, ('item-'+str(i) for i in range(50000)), 'test')
        archive.enqueue(self.con,['item-0','item-49999'],'test')
        self.assertEqual(archive.summary(self.con,self.settings)['counts'],{'pending':50000})
        first = archive.claim(self.con,'test')
        self.assertNotEqual(first['id'],archive.claim(self.con,'test')['id'])
        archive.init(self.con)
        self.assertEqual(archive.claim(self.con,'test')['id'], first['id'])

    def test_resume(self):
        p=self.settings.out/'example.wav'
        p.write_bytes(b'sample')
        archive.enqueue(self.con,[p],'test')
        self.con.execute('UPDATE jobs SET version=?',(archive.version(p),))
        self.con.commit()
        job=archive.claim(self.con,'test')
        jid=job['id']
        archive.save_row(self.con,jid,0,16000,{'a':'ראשון'})
        with self.assertRaises(ValueError):
            archive.save_row(self.con,jid,32000,1,{'a':'invalid'})
        archive.init(self.con)
        job=archive.claim(self.con,'test')
        self.assertEqual(job['position'],16000)
        with patch.object(archive,'windows',return_value=[bytes(16000)]) as slices, \
                patch.object(archive,'transcribe',return_value={'a':'שני'}):
            archive.process(self.con,job,self.settings)
            self.assertEqual(slices.call_args.args[1],16000)
        project=json.loads(next(self.settings.out.rglob('*.json')).read_text(encoding='utf-8'))
        self.assertEqual([r['t'] for r in project['rows']],[0,1])
        self.assertEqual(project['rows'][1]['stop'],2)
        self.assertIsNone(archive.claim(self.con,'test'))

    def test_parallel_resume(self):
        from concurrent.futures import ThreadPoolExecutor
        config=self.settings
        config.mode='parallel'
        config.check_model='turbo'
        config.every=2
        config.adopt=True
        source=config.out/'speech.wav'
        source.write_bytes(b'fixture')
        config.source=config.out
        archive.scan(self.con,config)
        job=archive.claim(self.con,config.batch)
        first={'a':'קטע לא ברור', 'reviewState':'pending'}
        second={'a':'קטע נוסף','reviewState':'skipped'}
        archive.save_row(self.con,job['id'],0,48000,first)
        archive.save_row(self.con,job['id'],48000,48000,second)
        archive.init(self.con)
        job=archive.claim(self.con,config.batch)
        with ThreadPoolExecutor(max_workers=1) as pool, patch.object(archive,'windows',return_value=[bytes(48000)]*2), \
             patch.object(archive,'compare_audio',return_value='קטע כן ברור') as check,patch.object(archive,'transcribe') as primary:
            config.executor=pool
            archive.process(self.con,job,config)
            self.assertEqual(check.call_count,1)
            primary.assert_not_called()
        rows=json.loads(next(config.out.rglob('*.json')).read_text(encoding='utf-8'))['rows']
        self.assertEqual(rows[0]['a'],'קטע לא ברור')
        self.assertEqual(rows[0]['text'],'קטע כן ברור')
        self.assertEqual(rows[1]['reviewState'],'skipped')
        self.assertFalse(archive.accept_draft('כמה מילים כתובות כאן',''))
        self.assertFalse(archive.accept_draft('כמה מילים כתובות כאן','חסר'))
        self.assertLess(archive.review_risk({'a':'טקסט','t':10,'stop':11}),0)

    def test_changed_file(self):
        p=self.settings.out/'demo.wav'
        p.write_bytes(b'sample')
        s=self.settings
        s.source=s.out
        archive.scan(self.con,s)
        pending=archive.claim(self.con,'test')
        p.write_bytes(b'changed recording')
        with self.assertRaises(ValueError):
            archive.process(self.con,pending,s)
        archive.scan(self.con,s)
        self.assertNotEqual(pending['id'],archive.claim(self.con,'test')['id'])

    def test_no_export_of_incomplete_tail(self):
        archive.enqueue(self.con, ['fake.wav'], 'test')
        job = archive.claim(self.con, 'test')
        archive.save_row(self.con, job['id'], 0, 1000, {'a': 'א'})
        archive.save_row(self.con, job['id'], 1000, 2000, {'a': 'ב'})
        with self.con:
            self.con.execute('DELETE FROM chunks WHERE start=1000')
        with self.assertRaisesRegex(ValueError, 'tail'):
            archive.export(self.con, job, self.settings)
        self.assertFalse(list(self.settings.out.rglob('*.json')))

    def test_yiddish_cli_settings(self):
        folder = self.settings.out
        (folder/'source').mkdir()
        batches = set()
        for mode, extra in [('yi', []), ('yi-large', []), ('parallel', ['--check-model', 'yi', '--adaptive'])]:
            args = ['kol_archive.py', str(folder/'source'), str(folder/'out'), '--scan-only', '--mode', mode, *extra]
            with patch.object(archive.sys, 'argv', args), patch.object(archive.signal, 'signal'), \
                    patch.object(archive, 'scan') as scan:
                archive.main()
                config = scan.call_args.args[1]
                self.assertIn('פאַרברענגען', config.prompt)
                batches.add(config.batch)
        self.assertEqual(len(batches), 3)
        self.assertEqual(archive.MODELS['yi-large'], ('yi-whisper-large-v3-ct2', 'yi'))

    def test_adaptive_language(self):
        for text in ['שהרבה מספר', 'עבוידס השם', 'הרב מראש', 'ביום טו כיסלב']:
            row = {'a': text, 'signal': {'weak':0, 'count':3}}
            self.assertTrue(archive.needs_review(row))
            self.assertEqual(row['a'], text)
        self.assertFalse(archive.needs_review({'a':'הרבה אנשים קנו מראש ספרים בכסלו'}))

    def test_adaptive_review(self):
        config = self.settings
        config.mode = 'parallel'
        config.check_model = 'turbo'
        config.every, config.adaptive, config.adopt = 8, True, False
        p = config.out/'test.wav'
        p.write_bytes(b'test')
        config.source = config.out
        archive.scan(self.con, config)
        job = archive.claim(self.con, 'test')
        rows = [
            {'a':'טקסט'},
            {'a':'[לא פוענח]', 'reason':'לא פוענח'},
            {'a':'קול חלש', 'acoustic':{'flags':['quiet']}},
            {'a':'לא ברור', 'signal':{'weak':2, 'count':10}},
            {'a':'[שמע חלש או שקט]', 'acoustic':{'flags':['silence']}, 'reason':'שקט'}
        ]
        with ThreadPoolExecutor(1) as pool, patch.object(archive, 'windows', return_value=[bytes(48000)]*5), \
                patch.object(archive, 'compare_audio', return_value='בדיקה') as compare, \
                patch.object(archive, 'transcribe', side_effect=rows):
            config.executor = pool
            archive.process(self.con, job, config)
        self.assertEqual(compare.call_count, 3)
        report = json.loads(next(config.out.rglob('*.json')).read_text(encoding='utf-8'))
        self.assertEqual([x['reviewState'] for x in report['rows']], ['skipped','done','done','done','skipped'])
        self.assertEqual(report['metrics']['quiet'], 1)
        self.assertEqual(report['metrics']['reviewed'], 3)
        self.assertEqual(report['metrics'], archive.summary(self.con, config)['completedMetrics'])

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_resume_after_secondary_failure(self):
        config = self.settings
        config.mode, config.check_model = 'parallel', 'yi'
        config.models, config.aliases = config.out, []
        config.every, config.adaptive, config.adopt, config.enhance = 4, True, False, True
        config.large, config.prompt = Mock(), ''
        config.large.transcribe.side_effect = [RuntimeError('interrupted'), ([SimpleNamespace(text='בדיקה')], None)]
        p = config.out/'test.wav'
        p.write_bytes(b'test')
        config.source = config.out
        archive.scan(self.con, config)
        job = archive.claim(self.con, 'test')
        raw = np.sin(np.arange(8000, dtype='float32'))*.001
        with ThreadPoolExecutor(1) as pool, patch.object(archive, 'read_pcm', return_value=[raw]), \
                patch.object(archive, 'load_zip'), patch.object(archive, 'zip_decode', return_value=('', [])) as decode, \
                patch.object(archive, 'LOCAL', SimpleNamespace()):
            config.executor = pool
            with self.assertRaisesRegex(RuntimeError, 'interrupted'):
                archive.process(self.con, job, config)
            archive.init(self.con)
            archive.process(self.con, archive.claim(self.con, 'test'), config)
            decode.assert_called_once()
            review_calls = config.large.transcribe.call_args_list
            self.assertEqual(len(review_calls), 2)
            for call in review_calls:
                np.testing.assert_array_equal(decode.call_args.args[1], call.args[0])
                self.assertEqual(call.kwargs['language'], 'yi')
            report = json.loads(next(config.out.rglob('*.json')).read_text(encoding='utf-8'))
            self.assertEqual(report['rows'][0]['reviewer'], 'ctyi')


@unittest.skipUnless(np is not None, 'requires numpy')
class SignalTests(unittest.TestCase):
    def setUp(self):
        archive.STOP.clear()

    @unittest.skipUnless(importlib.util.find_spec('av'), 'requires PyAV')
    def test_stereo_phase_and_tail(self):
        import wave
        with TemporaryDirectory() as tmp:
            path = Path(tmp)/'stereo.wav'
            left = np.arange(16237, dtype='<i2') - 8000
            right = -left
            left[8000:16000] = 0
            with wave.open(str(path), 'wb') as wav:
                wav.setparams((2, 2, archive.RATE, 0, 'NONE', ''))
                wav.writeframes(np.column_stack([left, right]).tobytes())
            before = path.read_bytes()
            audio = lambda mode: np.concatenate(list(archive.read_pcm(path, mode)))
            np.testing.assert_array_equal(audio('left'), left/32768.)
            np.testing.assert_array_equal(audio('right'), right/32768.)
            np.testing.assert_array_equal(audio('mix')[:8000], 0)
            expected = left.copy()
            expected[8000:16000] = right[8000:16000]
            np.testing.assert_array_equal(audio('auto'), expected/32768.)
            self.assertEqual(before, path.read_bytes())

    def test_silence_and_overlap_resume(self):
        raw = np.ones(archive.RATE*65 + 17, dtype='float32')
        raw[22*archive.RATE:23*archive.RATE] = 0
        raw[47*archive.RATE:49*archive.RATE] = 0
        fragments = np.array_split(raw, 217)
        cores = list(archive.with_context(fragments, 0, 6400))
        self.assertTrue(22*archive.RATE < len(cores[0][0]) < 23*archive.RATE)
        np.testing.assert_array_equal(np.concatenate([core for core, _ in cores]), raw)
        pos = len(cores[0][0])
        resumed = list(archive.with_context(fragments, pos, 6400))
        for (core, (l, r)), (saved, (sl, sr)) in zip(resumed, cores[1:], strict=True):
            np.testing.assert_array_equal(core, saved)
            np.testing.assert_array_equal(l, sl)
            np.testing.assert_array_equal(r, sr)
            np.testing.assert_array_equal(l, raw[pos-6400:pos])
            pos += len(core)
            np.testing.assert_array_equal(r, raw[pos:pos+6400])
        with self.assertRaisesRegex(ValueError, 'exceeds'):
            list(archive.with_context(fragments, len(raw)+1, 6400))

    def test_crop_and_fallback(self):
        raw = np.ones(16000, dtype='float32')
        context = (raw[:1600], raw[:1600])
        aligned = ('א ב ג ד', [[5,15,0],[80,120,1],[960,1150,0],[1100,1100,0]])
        with patch.object(archive, 'zip_decode', return_value=aligned):
            self.assertEqual(archive.decode_core(None, raw, context, False, {}),
                             ('ב ג', [[0,20,1],[860,1000,0]]))
        row = {}
        with patch.object(archive, 'zip_decode', side_effect=[('שכן', []), ('מקור', [])]):
            self.assertEqual(archive.decode_core(None, raw, context, False, row), ('מקור', []))
            self.assertTrue(row['contextFallback'])

    def test_condition(self):
        raw = np.sin(np.arange(48000, dtype='float32')*.25)*.001 + .04
        raw[24000] = 1
        backup = raw.copy()
        result = archive.condition(raw, True)
        np.testing.assert_array_equal(raw, backup)
        self.assertGreater(result[:16000].std(), .01)
        self.assertLess(abs(result[:16000].mean()), .001)
        self.assertLessEqual(np.max(np.abs(result)), .881)
        self.assertEqual(archive.acoustic(raw)['flags'], ['steady'])
        self.assertIn('clipping', archive.acoustic(np.ones(1024))['flags'])
        self.assertIn('quiet', archive.acoustic(np.ones(1024)*.001)['flags'])
        self.assertIn('silence', archive.acoustic(np.zeros(1024))['flags'])
        with self.assertRaises(ValueError):
            archive.acoustic(np.array([np.nan]))

    def test_batches(self):
        config = SimpleNamespace(mode='yi', lang='yi', prompt='', batch_size=3, aliases=[],
                                 large=SimpleNamespace(frames_per_second=100), batched=Mock())
        first, last = (np.full(n, .3, dtype='float32') for n in [42087, 12519])
        config.batched.transcribe.return_value = ([SimpleNamespace(seek=2800, text='סוף')], None)
        rows = archive.transcribe_batch([first, np.zeros(123), last], config)
        self.assertEqual([x['a'] for x in rows], ['[לא פוענח]', '[שמע חלש או שקט]', 'סוף'])
        call = config.batched.transcribe.call_args
        self.assertEqual(call.kwargs['language'], 'yi')
        self.assertFalse(call.kwargs['vad_filter'])
        for clip, expected in zip(call.kwargs['clip_timestamps'], [first, last], strict=True):
            start, end = int(clip['start']*16000), int(clip['end']*16000)
            np.testing.assert_array_equal(call.args[0][start:end], expected)
        config.batched.transcribe.return_value = ([SimpleNamespace(seek=5, text='לא משויך')], None)
        with self.assertRaisesRegex(ValueError, 'offset'):
            archive.transcribe_batch([first, last], config)

    def test_partial_batch_after_checkpoint(self):
        config = SimpleNamespace(mode='yi-large', lang='yi', prompt='', batch_size=2, aliases=[],
                                 large=SimpleNamespace(frames_per_second=100), batched=Mock())
        config.batched.transcribe.return_value = ([], None)
        raw = np.full(3*28*archive.RATE+1375, .2, dtype='float32')
        skip = 28*archive.RATE
        rows = list(archive.primary_rows([raw], skip, skip, config))
        self.assertEqual([len(chunk) for chunk, _ in rows], [skip, skip, 1375])
        self.assertEqual([len(call.kwargs['clip_timestamps']) for call in config.batched.transcribe.call_args_list], [2,1])
        self.assertTrue(all(row['a'] == '[לא פוענח]' for _, row in rows))

    @unittest.skipUnless(importlib.util.find_spec('faster_whisper'), 'requires faster-whisper')
    def test_installed_batch_pipeline_without_weights(self):
        from faster_whisper import BatchedInferencePipeline, WhisperModel
        from faster_whisper.feature_extractor import FeatureExtractor
        # Run the installed feature extraction, clip parser and seek mapping. Only the
        # tokenizer and neural network need weights, so replace them for this test.
        model = WhisperModel.__new__(WhisperModel)
        model.feature_extractor = FeatureExtractor()
        model.frames_per_second = 100
        model.hf_tokenizer = Mock()
        model.hf_tokenizer.token_to_id.return_value = 100
        model.hf_tokenizer.encode.return_value.ids = [1]
        model.hf_tokenizer.decode.side_effect = lambda ids: ['א', 'ב'][ids[0]]
        model.model = SimpleNamespace(is_multilingual=True)
        model.logger = Mock()
        pipeline = BatchedInferencePipeline(model)
        config = SimpleNamespace(mode='turbo', lang='he', prompt='', batch_size=4, aliases=[],
                                 large=model, batched=pipeline)
        outputs = [dict(tokens=[i], avg_logprob=-.5, no_speech_prob=.1) for i in range(2)]
        pcm = np.full(16037, .2, dtype='float32')
        with patch.object(pipeline, 'generate_segment_batched', return_value=(None, outputs)) as generate:
            rows = archive.transcribe_batch([pcm, np.zeros(614), pcm[:-147]], config)
        generate.assert_called_once()
        self.assertEqual(generate.call_args.args[0].shape[0], 2)
        self.assertEqual([row['a'] for row in rows], ['א', '[שמע חלש או שקט]', 'ב'])


if __name__=='__main__':
    unittest.main()
