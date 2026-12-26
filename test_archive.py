"""Standard library archive scheduling and failure tests. Audio and API keys are unnecessary."""
import contextlib
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest
from unittest.mock import patch
import kol_archive as archive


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


if __name__=='__main__':
    unittest.main()
