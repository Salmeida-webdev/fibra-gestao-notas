"""Local-only OCR experiment. Prints aggregate counts; never stores document text."""
import csv
import io
import os
import re
import subprocess
import unicodedata
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

IMAGES = Path(os.environ['FIBRA_QA_IMAGES'])
TESSDATA = os.environ['FIBRA_QA_TESSDATA']
TSV_CONFIG = '/usr/share/tesseract-ocr/5/tessdata/configs/tsv'

def clean(text):
    return ''.join(c for c in unicodedata.normalize('NFKD', text.upper()) if not unicodedata.combining(c))

def detect(tsv):
    rows = [r for r in csv.DictReader(io.StringIO(tsv), delimiter='\t') if r['text'].strip() and int(r['level']) == 5]
    lines = defaultdict(list)
    for r in rows:
        lines[(r['block_num'], r['par_num'], r['line_num'])].append(r)
    found = []
    for words in lines.values():
        words.sort(key=lambda w:int(w['left']))
        for i in range(len(words)-3):
            if [clean(w['text']).strip('.:') for w in words[i:i+4]] != ['VALOR', 'LIQUIDO', 'DA', 'NFS-E']:
                continue
            anchor = words[i]; x = int(anchor['left']); y = int(anchor['top']); h = int(anchor['height'])
            # Require a currency on the following row under this exact label.
            matches = []
            for r in rows:
                dy = int(r['top']) - y
                if not h <= dy <= h * 5 or abs(int(r['left']) - x) > h * 2:
                    continue
                token = r['text'].strip().replace(' ', '')
                if re.fullmatch(r'(?:R\$|\$)?\d{1,3}(?:\.\d{3})*,\d{2}', token) and float(r['conf']) >= 60:
                    matches.append(re.sub(r'\D', '', token))
            if len(matches) == 1:
                found.append(matches[0])
    return found[0] if found and len(set(found)) == 1 else None

def run(image):
    env = {**os.environ, 'TESSDATA_PREFIX': TESSDATA, 'OMP_THREAD_LIMIT': '1'}
    proc = subprocess.run(['tesseract', str(image), 'stdout', '-l', 'por', '--psm', '3', TSV_CONFIG],
        env=env, capture_output=True, text=True, timeout=90, check=True)
    return image.name, detect(proc.stdout)

if __name__ == '__main__':
    images = sorted(IMAGES.glob('pdf*_p*.png'))
    with ThreadPoolExecutor(max_workers=4) as pool:
        results = dict(pool.map(run, images))
    print('pages_checked:', len(results), 'candidate_pages:', sum(v is not None for v in results.values()))
    print('target_page_detected:', results.get('pdf2_p02.png') is not None)
    # Do not print candidates: these documents contain confidential financial data.
