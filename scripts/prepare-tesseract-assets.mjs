import { copyFile, mkdir } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const assets = [
  ['node_modules/tesseract.js/dist/worker.min.js', 'public/tesseract/worker.min.js'],
  ['node_modules/tesseract.js/LICENSE.md', 'public/tesseract/LICENSE-APACHE-2.0.txt'],
  ['node_modules/tesseract.js-core/tesseract-core-simd-lstm.wasm.js', 'public/tesseract/tesseract-core-simd-lstm.wasm.js'],
  ['node_modules/tesseract.js-core/LICENSE', 'public/tesseract/LICENSE-TESSERACT-CORE-APACHE-2.0.txt'],
  ['node_modules/@tesseract.js-data/por/4.0.0_best_int/por.traineddata.gz', 'public/tessdata/por/4.0.0_best_int/por.traineddata.gz'],
]

for (const [source, destination] of assets) {
  const target = resolve(root, destination)
  await mkdir(dirname(target), { recursive: true })
  await copyFile(resolve(root, source), target)
}

console.log('Tesseract local runtime assets prepared from locked npm dependencies.')
