/** 在构建后核对实发资源和运行时约定。只读 public、dist 及项目本身的采样索引。 */
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import { brotliDecompressSync, gunzipSync } from 'node:zlib'
import { Mesh } from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { tracks } from '../src/audio/tracks'
import { CUES, RATE, BANK_BYTES } from '../src/audio/cues'

async function asset(name: string) {
  const [source, shipped] = await Promise.all(['public','dist'].map(dir =>
    readFile(new URL('../' + dir + '/' + name, import.meta.url))))
  assert.ok(source.length && shipped.equals(source), name + ' 构建副本不匹配，请先运行 npm run build')
  return source
}

async function model(file: string) {
  const bytes = await asset('models/' + file)
  const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '')
  const materials = new Set<string>()
  let triangles = 0
  for (const n of [1,2,3]) {
    const player = scene.getObjectByName('Player'+n)
    assert.ok(player, file + ' 缺少座位 ' + n)
    for (const part of ['Body','Head','Fan','Left','Right','ArmL','ArmR','EarL','EarR',
      'Tail','Bell','EyeL','EyeR','LidL','LidR',...(n===1 ? ['Pendant'] : n===2 ? ['WingL','WingR'] : [])]) {
      const unit = part+n
      const object = player.getObjectByName(unit)
      assert.ok(object, file + ' 缺少 ' + unit)
      if (/^(Wing|Lid)/.test(unit)) {
        let keys = 0
        object.traverse(o => {
          if (o instanceof Mesh) keys = Math.max(keys, o.morphTargetInfluences?.length ?? 0)
        })
        assert.equal(keys,part.startsWith('Wing') ? 1 : 4, unit + ' 形态键数量有误')
      }
    }
    player.traverse(o => {
      if (!(o instanceof Mesh)) return
      const g = o.geometry
      const vertices = g.getAttribute('position').count
      assert.equal(g.getAttribute('normal')?.count, vertices)
      assert.equal(g.getAttribute('color')?.count, vertices, o.name + ' 缺少顶点色')
      g.computeBoundingSphere()
      assert.ok(Number.isFinite(g.boundingSphere?.radius) && g.boundingSphere.radius > 0)
      triangles += (g.index?.count ?? vertices) / 3
      for (const material of [o.material].flat()) materials.add(material.name)
    })
  }
  for (const finish of ['Glass','Gilt','Glaze','Silk']) assert.ok(materials.has(finish), file + ' 缺少材质 ' + finish)
  assert.ok(Number.isInteger(triangles) && triangles > 0)
  return {file, bytes:bytes.length, triangles}
}

async function checkBank() {
  const wav = await asset('audio/teahouse-foley.wav')
  assert.equal(wav.length,BANK_BYTES)
  assert.equal(wav.toString('ascii',0,4),'RIFF')
  assert.equal(wav.toString('ascii',8,16),'WAVEfmt ')
  assert.equal(wav.readUInt16LE(20),1)
  assert.equal(wav.readUInt16LE(22),1)
  assert.equal(wav.readUInt32LE(24),RATE)
  assert.equal(wav.readUInt16LE(34),16)
  assert.equal(wav.toString('ascii',36,40),'data')
  assert.equal(wav.readUInt32LE(40),wav.length - 44)
  let previousEnd = 0
  for (const [key, [start,count]] of Object.entries(CUES)) {
    const end = start + count
    assert.ok(start >= previousEnd && count > 0 && 44 + end*2 <= wav.length, key + ' 越界或与上段重叠')
    let peak = 0
    for (let i = start; i < end; i++) peak = Math.max(peak,Math.abs(wav.readInt16LE(44+i*2)))
    assert.ok(peak > 0 && peak < 32767, key + ' 空白或削波')
    previousEnd = end
  }
  return {samples:Object.keys(CUES).length, rate:RATE, bytes:wav.length}
}

async function checkCompression() {
  const names = (await readdir(new URL('../dist/assets/', import.meta.url)))
    .filter(name => /\.(js|css)$/.test(name)).map(name => 'assets/' + name)
  assert.ok(names.some(name => name.endsWith('.js')) && names.some(name => name.endsWith('.css')))
  names.push('models/guardians.glb', 'models/guardians-detail.glb')
  let original = 0, encoded = 0
  for (const name of names) {
    const [raw, br] = await Promise.all(['','.br'].map(suffix =>
      readFile(new URL('../dist/' + name + suffix, import.meta.url))))
    assert.ok(br.length < raw.length && brotliDecompressSync(br).equals(raw), name + ' 压缩副本不匹配')
    original += raw.length
    encoded += br.length
  }
  return { files: names.length, original, encoded }
}

const compression = await checkCompression()
const regular = await model('guardians.glb')
const fine = await model('guardians-detail.glb')
assert.ok(fine.triangles > regular.triangles)
const lighting = await asset('art/teahouse-light.bin')
assert.equal(gunzipSync(lighting).length,384*512*4*2)
const bank = await checkBank()
await Promise.all(['art/pavilion.webp','art/teahouse.webp','audio/rain.mp3',
  ...Object.values(tracks).flatMap(t => ['audio/'+t.file, 'audio/'+t.mobile])].map(asset))
console.log(JSON.stringify({regular,fine,bank,compression,environmentBytes:lighting.length}))
