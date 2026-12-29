"""Local cascade acceptance checks. Generated PCM, no network or model weights."""
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import Mock, patch
import wave

import kol_archive as archive

if importlib.util.find_spec('numpy'):
    import numpy as np
else:
    np = None

RATE = archive.RATE


def segment(text, score=-.27, **kwargs):
    return SimpleNamespace(text=text, avg_logprob=score, **kwargs)


def voice(seconds):
    t = np.arange(int(seconds * RATE), dtype='float32') / RATE
    return (.25 + .24*np.sin(6.2*t)) * np.sin(1200*t)


class CascadeTests(unittest.TestCase):
    def setUp(self):
        archive.STOP.clear()
        self.addCleanup(archive.STOP.clear)
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        root = Path(tmp.name)
        self.source, self.out = root/'source', root/'out'
        self.source.mkdir()
        self.args = ['kol_archive.py', str(self.source), str(self.out), '--mode', 'cascade']

    def invoke(self, *extra):
        with patch.object(archive.sys, 'argv', self.args+list(extra)), patch.object(archive.signal,'signal'):
            archive.main()

    def cli(self, *extra):
        with patch.object(archive, 'scan') as scan:
            self.invoke('--scan-only', *extra)
            return scan.call_args.args[1]

    def report(self):
        status = json.loads((self.out/'status.json').read_text())
        report = json.loads(next((self.out/'results').rglob('*.json')).read_text(encoding='utf-8'))
        self.assertEqual(status['completedMetrics'], report['metrics'])
        self.assertEqual(status['cascadeMetrics'], report['cascadeMetrics'])
        return report

    def test_cli_isolated_queues(self):
        he = self.cli()
        yi = self.cli('--language', 'yi')
        self.assertEqual(he.check_model, 'large')
        self.assertEqual(yi.check_model, 'yi-large')
        self.assertIn('פאַרברענגען', yi.prompt)
        self.assertEqual(he.batch, self.cli('--language','he','--retry').batch)
        self.assertNotEqual(he.batch, self.cli('--review-logprob','-0.5').batch)
        self.assertEqual(len({he.batch, yi.batch, self.cli('--batch-size','4').batch,
                              self.cli('--adopt').batch, self.cli('--cuda').batch}), 5)
        folders = [self.source/'turbo', self.source/'large']
        args = ['--local-model',str(folders[0]),'--local-check-model',str(folders[1])]
        for bad in [args[:2], args[2:], args, ['--check-model','yi'], ['--overlap-ms','300'],
                    ['--review-logprob','nan'], ['--review-logprob','1'], ['--every','2']]:
            with self.assertRaises(SystemExit), contextlib.redirect_stderr(io.StringIO()):
                self.cli(*bad)
        for folder in folders:
            folder.mkdir()
            for name in ['config.json','tokenizer.json','model.bin']:
                (folder/name).write_bytes(b'test')
        original = self.cli(*args).batch
        (folders[1]/'model.bin').write_bytes(b'updated test')
        self.assertNotEqual(original, self.cli(*args).batch)

    def test_quality_flags(self):
        quality = archive.hypothesis_quality(
            [segment('א', -.5), segment('ב', -.91, no_speech_prob=.72, compression_ratio=2.85)],
            'א ב','')
        self.assertEqual(quality['logProb'], -.91)
        self.assertEqual(quality['flags'], ['lowConfidence','noSpeech','compression'])
        for text, flag in [('','empty'), ('English only','script'), ('א ב ג','promptEcho')]:
            self.assertIn(flag, archive.hypothesis_quality([segment(text)], text, 'א ב ג ד')['flags'])
        self.assertFalse(archive.hypothesis_quality([segment('װײ')], 'װײ', '')['flags'])
        self.assertEqual(archive.hypothesis_quality([segment('זה',-.51)], 'זה', '', -.5)['flags'],
                         ['lowConfidence'])

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_interrupt_after_primary_and_resume_without_reloading_it(self):
        (self.source/'speech.wav').write_bytes(b'fixture')
        turbo, large = Mock(), Mock()
        def interrupt(*args, **kwargs):
            archive.STOP.set()
            return [segment(kwargs['initial_prompt'])], None
        turbo.transcribe.side_effect = interrupt
        large.transcribe.return_value = ([], None)
        with patch.object(archive,'read_pcm',return_value=[voice(3)]), \
                patch.object(archive,'load_whisper',side_effect=[turbo,large]) as loader:
            self.invoke()
            self.assertEqual(loader.call_count, 1)
            self.assertFalse((self.out/'results').exists())
            self.assertEqual(json.loads((self.out/'status.json').read_text())['counts'], {'pending':1})
            archive.STOP.clear()
            self.invoke()
            self.assertEqual([c.args[0] for c in loader.call_args_list], ['turbo','large'])
            self.assertIsNone(large.transcribe.call_args.kwargs['initial_prompt'])
            project = self.report()
            row = project['rows'][0]
            self.assertTrue(row['reviewWithoutPrompt'])
            self.assertEqual(row['reviewQuality']['flags'], ['empty'])
            self.assertEqual(project['cascadeMetrics']['emptyCheck'], 1)
            self.assertNotIn('text', row)

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_segmentation_restarts_at_every_checkpoint(self):
        raw = np.concatenate([np.zeros(4*RATE),voice(4),np.zeros(2*RATE),voice(32),
                              np.zeros(41*RATE),voice(37), np.zeros(13)]).astype('float32')
        complete = list(archive.cascade_windows(np.array_split(raw, 91), 0))
        np.testing.assert_array_equal(np.concatenate([c for c,_ in complete]), raw)
        self.assertTrue(all(0 < len(c) <= 28*RATE for c,_ in complete))
        self.assertIn('pause', [why for _,why in complete])
        self.assertIn('silence', [why for _,why in complete])
        pos = 0
        for index, (chunk, boundary) in enumerate(complete):
            if boundary == 'silence':
                np.testing.assert_array_equal(chunk, 0)
            pos += len(chunk)
            tail = archive.cascade_windows(np.array_split(raw, 117), pos)
            for (part, reason),(expected, why) in zip(tail, complete[index+1:], strict=True):
                self.assertEqual(reason, why)
                np.testing.assert_array_equal(part, expected)
        with self.assertRaisesRegex(ValueError, 'exceeds'):
            list(archive.cascade_windows([raw],len(raw)+1))

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_relative_pause_and_tail(self):
        raw = np.full(33*RATE, .1, dtype='float32')
        raw[18*RATE:19*RATE] = .003
        cut, why = archive.cascade_cut(raw[:30*RATE])
        self.assertEqual(why, 'pause')
        self.assertTrue(18*RATE < cut < 19*RATE)
        weak = np.full(28*RATE+13, .0001, dtype='float32')
        windows = list(archive.cascade_windows([weak],0))
        self.assertEqual([b for _,b in windows], ['limit','end'])
        self.assertGreaterEqual(len(windows[-1][0]), 2*RATE)
        np.testing.assert_array_equal(np.concatenate([x for x,_ in windows]), weak)

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_batch_failure_resume(self):
        config = self.cli('--batch-size','4','--language','yi','--adopt')
        (self.source/'example.wav').write_bytes(b'fixture')
        config.large = SimpleNamespace(frames_per_second=100)
        config.batched, config.checker = Mock(), Mock()
        words = 'די ערשטע ווערטער פון היינט'
        alternative = 'די ערשטע ווערטער פון נעכטן'
        config.batched.transcribe.return_value = ([segment(words, -.93, seek=0),
                                                   segment('עס איז גוט', -.91, seek=2800)], None)
        config.checker.transcribe.side_effect = [([segment(alternative)], None), RuntimeError('interrupted'),
                                                 ([segment('עס איז גוט')], None)]
        raw = np.concatenate([voice(5),np.zeros(2*RATE),voice(4)]).astype('float32')
        with contextlib.closing(archive.connect(config.db)) as con, patch.object(archive,'read_pcm',return_value=[raw]):
            archive.scan(con, config)
            job = archive.claim(con, config.batch)
            with self.assertRaisesRegex(RuntimeError, 'interrupted'):
                archive.process(con, job, config)
            records = con.execute('SELECT data FROM chunks ORDER BY start').fetchall()
            self.assertEqual([json.loads(r[0])['reviewState'] for r in records], ['done','skipped','pending'])
            self.assertFalse((self.out/'results').exists())
            archive.init(con)
            job = archive.claim(con, config.batch)
            self.assertEqual(job['position'], len(raw))
            # A changed decoder or short read must not assign a check to the wrong span.
            with patch.object(archive, 'read_pcm', return_value=[raw[:-1]]), \
                    self.assertRaisesRegex(ValueError, 'boundary mismatch'):
                archive.process(con, job, config)
            self.assertEqual(config.checker.transcribe.call_count, 2)
            self.assertFalse((self.out/'results').exists())
            archive.process(con,job,config)
            archive.report(con,config)
            self.assertEqual(config.batched.transcribe.call_count, 1)
            self.assertEqual(config.checker.transcribe.call_count, 3)
            for call in config.checker.transcribe.call_args_list:
                self.assertEqual(call.kwargs['language'], 'yi')
                self.assertEqual(call.kwargs['beam_size'], 5)
            self.assertEqual(config.batched.transcribe.call_args.kwargs['beam_size'], 1)
            np.testing.assert_array_equal(config.checker.transcribe.call_args.args[0], raw[-int(4.2*RATE):])
            project = self.report()
            first, silent, last = project['rows']
            self.assertEqual(first['a'], words)
            self.assertEqual(first['text'], alternative)
            self.assertEqual(first['b'], first['machineDraft'])
            self.assertEqual(first['engine'], 'ctyi')
            self.assertEqual(first['reviewer'], 'ctyifull')
            self.assertEqual(first['stop'], silent['t'])
            self.assertEqual(silent['stop'], last['t'])
            self.assertEqual(last['stop'], len(raw)/RATE)
            self.assertNotIn('b',silent)
            counts = project['cascadeMetrics']
            self.assertEqual(counts['primarySamples'] + counts['silenceSamples'], len(raw))
            self.assertEqual(counts['primarySamples'], counts['checkedSamples'])
            self.assertEqual(counts['adopted'], 1)
            self.assertEqual(counts['disagreements'], 1)

    @unittest.skipUnless(np is not None and importlib.util.find_spec('av'), 'requires PyAV + numpy')
    def test_wave_to_json_subtitles_and_text(self):
        path = self.source/'sample.wav'
        pcm = np.concatenate([voice(4), np.zeros(2*RATE), voice(4)])
        with wave.open(str(path), 'wb') as out:
            out.setparams((1,2,RATE,0,'NONE',''))
            out.writeframes((pcm*32767).astype('<i2').tobytes())
        original = path.read_bytes()
        (self.source/'duplicate.wav').write_bytes(original)
        turbo, large = Mock(), Mock()
        first = 'כמה מילים ברורות בתחילת ההקלטה'
        second = 'בקטע הזה אומרים 14 מילים'
        turbo.transcribe.side_effect = [([segment(first)],None),([segment(second,-.92)],None)]
        large.transcribe.return_value = ([segment(second.replace('14','15'))],None)
        with patch.object(archive, 'load_whisper',side_effect=[turbo,large]) as loader:
            self.invoke('--adopt')
            self.assertEqual([call.args[0] for call in loader.call_args_list], ['turbo','large'])
            self.assertEqual(turbo.transcribe.call_count, 2)
            self.assertEqual(large.transcribe.call_count, 1)
            self.assertEqual(large.transcribe.call_args.kwargs['language'],'he')
            project = self.report()
            self.assertEqual(project['metrics']['reviewed'], 1)
            self.assertEqual(project['cascadeMetrics']['adopted'], 0)
            self.assertEqual(project['rows'][2]['reviewer'], 'ctlarge')
            self.assertEqual(project['rows'][2]['a'], second)
            txt = next((self.out/'results').rglob('*.txt')).read_text(encoding='utf-8')
            self.assertIn(second, txt)
            self.assertNotIn('15', txt)
            subtitles = next((self.out/'results').rglob('*.srt')).read_text(encoding='utf-8')
            self.assertIn('00:00:05,800 --> 00:00:10,000',subtitles)
            self.assertEqual(original, path.read_bytes())
            self.invoke('--adopt','--retry')
            self.assertEqual(loader.call_count, 2)
            self.assertEqual(json.loads((self.out/'status.json').read_text())['counts'], {'done':1,'duplicate':1})

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_full_check_keeps_silence_and_respects_beam(self):
        (self.source/'example.wav').write_bytes(b'fixture')
        turbo, large = Mock(), Mock()
        turbo.transcribe.return_value = ([segment('ביטוי נקי באמצע ההקלטה של היום')], None)
        large.transcribe.return_value = ([segment('ביטוי נקי באמצע ההקלטה של היום')], None)
        raw = np.concatenate([voice(4),np.zeros(2*RATE),voice(4)])
        with patch.object(archive,'read_pcm',return_value=[raw]), patch.object(archive,'load_whisper',side_effect=[turbo,large]):
            self.invoke('--check-all','--review-beam','3')
        self.assertEqual(large.transcribe.call_count, 2)
        self.assertEqual(large.transcribe.call_args.kwargs['beam_size'], 3)
        self.assertEqual([r['reviewState'] for r in self.report()['rows']],['done','skipped','done'])

    def test_recovery_needs_content_and_strong_reviewer(self):
        row = dict(a='כאן מסבירים את החידוש ואחר כך בא בא בא בא',
                   b='כאן מסבירים את החידוש ואחר כך מתקדמים הלאה',
                   primaryQuality=dict(flags=['compression']),reviewQuality=dict(flags=[],logProb=-.22))
        self.assertTrue(archive.recovery_candidate(row))
        self.assertFalse(archive.recovery_candidate(dict(row, b=row['a'])))
        self.assertFalse(archive.recovery_candidate(dict(row, reviewQuality=dict(flags=['noSpeech']))))
        self.assertFalse(archive.stable_terms(['אין'],['יש']))
        self.assertFalse(archive.stable_terms(['ניט'],['יא']))
        self.assertEqual(archive.cascade_words('מוֹרֶה מ״מ'),['מורה','ממ'])

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_no_load_for_silence(self):
        (self.source/'silent.wav').write_bytes(b'fixture')
        with patch.object(archive,'read_pcm',return_value=[np.zeros(RATE*63)]), patch.object(archive,'load_whisper') as loader:
            self.invoke('--batch-size','4')
            loader.assert_not_called()
        self.assertEqual(self.report()['cascadeMetrics']['silenceSamples'], RATE*63)

    @unittest.skipUnless(np is not None, 'requires numpy')
    def test_model_failure_keeps_queue_pending(self):
        for i in range(12):
            (self.source/f'audio-{i}.wav').write_bytes(bytes([i]))
        with patch.object(archive,'read_pcm',return_value=[voice(1)]), \
                patch.object(archive,'load_whisper',side_effect=OSError('offline')) as loader:
            with self.assertRaises(SystemExit) as failure:
                self.invoke()
            self.assertEqual(failure.exception.code, 2)
            loader.assert_called_once()
        status = json.loads((self.out/'status.json').read_text())
        self.assertEqual(status['counts'], {'error':1, 'pending':11})
        self.assertEqual(status['cascadeMetrics']['primarySamples'], 0)


if __name__ == '__main__':
    unittest.main()
