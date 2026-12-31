import * as THREE from 'three'
import { mulberry32 } from '../core/rng'

/** 一张平铺纹理，四个通道分别是细砂、铜拉丝、釉面开片和丝线的方向。 */
function engravingMap() {
  const size = 256, cells = 11
  const rand = mulberry32(12388)
  const seeds = Array.from({ length: cells * cells }, () => [rand() * .8 + .1, rand() * .8 + .1])
  const values = new Uint8ClampedArray(size * size * 4)
  for (let y = 0; y < size; y++) {
    const scratch = rand() ** 3
    for (let x = 0; x < size; x++) {
      const u = cells * x / size + .03 * Math.sin(y * Math.PI / 8)
      const v = cells * y / size + .04 * Math.cos(x * Math.PI / 16)
      let near = 10, far = 10
      for (let j = Math.floor(v)-1; j <= Math.floor(v)+1; j++) {
        for (let i = Math.floor(u)-1; i <= Math.floor(u)+1; i++) {
          const [dx,dy] = seeds[(i + cells) % cells + cells * ((j + cells) % cells)]
          const d = (i + dx - u) ** 2 + (j + dy - v) ** 2
          if (d < near) { far = near; near = d }
          else if (d < far) far = d
        }
      }
      const at = 4 * (y * size + x)
      const grain = rand()
      values[at] = grain * 255
      values[at + 1] = 255 * (scratch * .66 + grain * .34)
      values[at + 2] = 255 * Math.max(0, 1 - (Math.sqrt(far) - Math.sqrt(near)) * 18)
      values[at + 3] = ((x - y) & 3) < 2 ? 220 : 38
    }
  }
  const texture = new THREE.DataTexture(new Uint8Array(values.buffer),size,size,THREE.RGBAFormat)
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping
  texture.generateMipmaps = true
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.magFilter = THREE.LinearFilter
  texture.needsUpdate = true
  return texture
}

// 使用模型本地坐标，旋转时纹样紧贴每块零件。斜面按法线混合，耳尖与后脑不会出现贴图接缝。
const detail = {
  Glaze: `
    float fleck = seed.r - .5;
    // 红漆的开片很浅，浅色瓷釉在凹痕中有少量冷色积釉。
    float glaze = 1.0 - smoothstep(.09, .43, diffuseColor.r - diffuseColor.g);
    float crack = seed.b * (.19 + .81 * glaze);
    diffuseColor.rgb *= vec3(1.0 + fleck * .048) - crack * vec3(.139,.107,.088);
    roughnessFactor += .055 * crack + .05 * fleck + .028 * (1.0 - glaze);
    float relief = .037 * fleck - crack * .051;
  `,
  Gilt: `
    float brush = seed.g - .33;
    diffuseColor.rgb *= 1.01 - .17 * brush;
    roughnessFactor += .163 * brush;
    float relief = -.16 * brush;
  `,
  Silk: `
    float fiber = seed.a - .5;
    diffuseColor.rgb *= .954 + .188 * fiber + .06 * seed.r;
    roughnessFactor += .17 * fiber;
    float relief = fiber * .143;
  `,
}

export function finishGuardians(model: THREE.Group) {
  const map = engravingMap()
  const seen = new Set<THREE.Material>()
  model.traverse(o => {
    if (!(o instanceof THREE.Mesh)) return
    const mat = o.material
    if (!(mat instanceof THREE.MeshPhysicalMaterial) || seen.has(mat)) return
    seen.add(mat)
    if (mat.name === 'Glass') {
      // 眼睛与宝石共用玻璃材质。保留随头部转动的窗光，减弱第二层白色反射。
      mat.roughness = .252
      mat.clearcoat = .153
      mat.clearcoatRoughness = .318
      return
    }
    if (!Object.prototype.hasOwnProperty.call(detail, mat.name)) return
    const surface = mat.name as keyof typeof detail
    if (surface === 'Glaze') {
      mat.clearcoat = .19
      mat.clearcoatRoughness = .325
      mat.roughness = .449
    }
    mat.customProgramCacheKey = () => 'tea-' + surface
    mat.onBeforeCompile = shader => {
      shader.uniforms.etch = { value: map }
      const varying = 'varying vec3 reliefUV; varying vec3 reliefWeights;\n'
      shader.vertexShader = varying + shader.vertexShader.replace('#include <begin_vertex>', `
        #include <begin_vertex>
        reliefUV = position * 1.628;
        reliefWeights = normal * normal;
        reliefWeights *= reliefWeights;
      `)
      shader.fragmentShader = varying + 'uniform sampler2D etch;\n' +
        shader.fragmentShader.replace('#include <roughnessmap_fragment>', `
          #include <roughnessmap_fragment>
          vec3 wt = reliefWeights / max(dot(reliefWeights,vec3(1.0)), .0001);
          vec4 seed = texture2D(etch,reliefUV.yz)*wt.x
                    + texture2D(etch,reliefUV.xy)*wt.z
                    + texture2D(etch,reliefUV.xz)*wt.y;
          ${detail[surface]}
        `).replace('#include <normal_fragment_maps>', `
          #include <normal_fragment_maps>
          vec2 slope = vec2(dFdx(relief), dFdy(relief));
          normal = normalize(normal - vec3(slope,0.));
        `)
    }
  })
  return () => map.dispose()
}
