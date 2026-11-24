import csv
import io
import os
import unittest

os.environ.setdefault('FIBRA_QA_IMAGES', '.')
os.environ.setdefault('FIBRA_QA_TESSDATA', '.')
from experiment_nfse_ocr import detect

FIELDS = ['level', 'block_num', 'par_num', 'line_num', 'left', 'top', 'width', 'height', 'conf', 'text']

def tsv(tokens):
    output = io.StringIO()
    writer = csv.writer(output, delimiter='\t', lineterminator='\n')
    writer.writerow(FIELDS)
    for text, x, y, line, confidence in tokens:
        writer.writerow([5, 1, 1, line, x, y, 25, 10, confidence, text])
    return output.getvalue()

def header(x=100):
    return [('VALOR', x, 100, 1, 95), ('LÍQUIDO', x+35, 100, 1, 95), ('DA', x+75, 100, 1, 95), ('NFS-e', x+95, 100, 1, 95)]

class LayoutExperimentTest(unittest.TestCase):
    def test_selects_the_amount_below_the_matching_column(self):
        words = header() + [('R$99,00', 10, 115, 2, 95), ('R$1.234,50', 100, 115, 2, 95), ('R$77,00', 300, 115, 2, 95)]
        self.assertEqual(detect(tsv(words)), '123450')

    def test_disagreement_between_two_labels_stays_unresolved(self):
        words = header(100) + header(300) + [('R$1.234,50', 100, 115, 2, 95), ('R$1.234,60', 300, 115, 2, 95)]
        self.assertIsNone(detect(tsv(words)))

    def test_low_confidence_is_not_accepted(self):
        self.assertIsNone(detect(tsv(header() + [('R$1.234,50', 100, 115, 2, 30)])))

    def test_does_not_use_unrelated_total(self):
        self.assertIsNone(detect(tsv([('VALOR', 100, 100, 1, 95), ('TOTAL', 135, 100, 1, 95), ('R$1.234,50', 100, 115, 2, 95)])))

if __name__ == '__main__':
    unittest.main()
