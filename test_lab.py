import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
import wave
import zipfile
from kol_lab import align, combine, compare, learn


class Lab(unittest.TestCase):
    def test_aligned(self):
        row = {'t':12, 'stop':15, 'a':'דער רבי זאגט אין ספר התניה היום'}
        good = dict(row, ok=True)
        d = {'rows':[good, row]}
        self.assertEqual(align(d, 'פתיחה דער רבי זאגט אין ספר התניא היום ועוד'), 1)
        self.assertFalse(row['match']['verified'])
        self.assertEqual(row['advice'][0]['text'], 'דער רבי זאגט אין ספר התניא היום')
        self.assertNotIn('advice', good)
        self.assertNotIn('text', row)
        self.assertEqual(row['t'], 12)

    def test_ambiguous(self):
        row = {'a':'היום למדנו יחד פרק אחד בספר התניא'}
        self.assertEqual(align({'rows':[row]}, (row['a']+' ')*2), 0)

    def package(self, d, n, **kw):
        b = io.BytesIO()
        with wave.open(b,'wb') as writer:
            writer.setparams((1,2,16000,0,'NONE',''))
            writer.writeframes(bytes([n,0])*16000)
        rec = dict(id=str(n),text='דברי תורה',group='one',speaker='s',lang='he',
                   audio='audio/a.wav',split='dev',verified=True,trainingAllowed=False)
        rec.update(kw)
        p = d/f'{n}.zip'
        with zipfile.ZipFile(p,'w') as z:
            z.writestr('manifest.jsonl', json.dumps(rec))
            z.writestr(rec['audio'], b.getvalue())
        return p

    def test_train_only(self):
        with TemporaryDirectory() as tmp:
            d = Path(tmp)
            paths = [self.package(d, i, group=str(i), split='train', trainingAllowed=True,
                                  text='מאמר חסידות') for i in (1,2)]
            paths.append(self.package(d, 3, group='test', split='test'))
            combine(paths, d/'data')
            manifest, pred = d/'data/manifest.jsonl', d/'engine.jsonl'
            records = [json.dumps(dict(id=str(i),text='מאמר חסידס')) for i in (1,2,3)]
            pred.write_text(chr(10).join(records))
            self.assertRaises(ValueError,learn,manifest,pred,d/'lex.json')
            pred.write_text(chr(10).join(records[:2]))
            self.assertEqual(learn(manifest,pred,d/'lex.json')['proposed'],1)
            lex = json.loads((d/'lex.json').read_text(encoding='utf-8'))
            self.assertEqual(lex['terms'],[['חסידס','חסידות']])
            self.assertTrue(lex['proposed'])

    def test_merge_and_score(self):
        with TemporaryDirectory() as tmp:
            d = Path(tmp)
            out = d/'data'
            first = self.package(d,1)
            self.assertRaises(ValueError, combine, [first, self.package(d,2,split='test')], out)
            self.assertFalse(out.exists())
            self.assertRaises(ValueError, combine, [self.package(d,3,audio='../outside.wav')], out)
            self.assertRaises(ValueError, combine, [self.package(d,4,verified=False)], out)
            self.assertEqual(combine([first], out)['splits']['dev']['count'],1)
            pred = d/'engine.jsonl'
            pred.write_text('{"id":"1","text":""}')
            score = compare(out/'manifest.jsonl',[pred],'dev')
            self.assertEqual(score['engine']['all']['wer'], 1)
            pred.write_text('')
            self.assertRaises(ValueError, compare, out/'manifest.jsonl',[pred],'dev')


if __name__ == '__main__':
    unittest.main()
