import * as THREE from 'three'
import type { Seat } from '../core/deal'
import { mulberry32 } from '../core/rng'
import { playFootprint } from './Table'
import { type Tweens, linear } from './tween'

export interface Effects {
  bomb(tier: number, seat?: Seat, count?: number): void
  wild(seat?: Seat, count?: number): void
}

// 仅在呢面反光。轮廓从牌组边缘发出，深度测试保留牌头和已打出牌的可读性。
const ripple = `
  uniform float progress, strength, king;
  uniform vec2 halfSize;
  varying vec2 plane;
  void main(){
    vec2 d = abs(plane) - halfSize + .225;
    float edge = length(max(d,0.)) + min(max(d.x,d.y),0.) - .225;
    float front = (.53 + .91*strength) * (1.-pow(1.-progress,3.));
    float q = edge-front;
    float aa = max(fwidth(q),.012);
    float band = 1.-smoothstep(.009,.015+aa,abs(q));
    float bloom = exp(-6.*abs(q));
    float echo = 1.-smoothstep(.006,.012+aa,abs(q + .141));
    float fade = pow(max(0.,1.-progress),2.);
    float pool = exp(-abs(edge)*3.) * (1.-smoothstep(0.,.42,progress));
    float a = fade*(band*.6 + bloom*.39 + echo*(.08+strength*.39)) + .38*pool;
    vec3 gold = mix(vec3(1.,.775,.31),vec3(1.,.349,.128),.39*strength + king*.3);
    gl_FragColor = vec4(gold, min(a, .94));
  }
`

// 粒子保留真实世界坐标与重力，在相机空间展开微小的高光，避免方形亮点。
const glints = `
  attribute vec4 seed;
  uniform float progress, strength, king, blessing;
  uniform vec2 halfSize;
  varying vec2 xy;
  varying vec4 hue;
  void main(){
    float t = clamp((progress - seed.z*.108) / (.63 + .26*seed.w),0.,1.);
    float a = seed.x + t * (seed.y-.5) * blessing;
    vec2 dir = vec2(cos(a),sin(a));
    vec2 foot = halfSize*dir/max(abs(dir.x),abs(dir.y));
    float reach = (.48+seed.z*.9)*(.69+1.18*strength)*(1.-.64*blessing);
    float slide = t*(2.-t);
    vec2 xz = foot*(.71+.28*seed.w) + dir*reach*slide;
    float h = .074 + t*(2.15+1.7*strength)*(.32+seed.y) - t*t*(3.37+.9*strength);
    h = mix(h,.1 + t*(.4+seed.w*1.09),blessing);
    vec4 view = modelViewMatrix*vec4(xz.x,h,xz.y,1.);
    float size = (.049+.097*seed.w)*(.75+.44*strength);
    vec2 p = position.xy;
    float spin = seed.x+t*(1.5+seed.z*4.);
    view.xy += p*size;
    xy = mat2(cos(spin), -sin(spin), sin(spin), cos(spin))*p;
    gl_Position = projectionMatrix*view;
    float flicker = .67+.33*sin(t*17.+seed.z*12.);
    float alpha = smoothstep(0.,.09,t)*(1.-smoothstep(.34,1.,t))*flicker;
    vec3 colour = mix(vec3(1.,.51,.097),vec3(1.,.967,.724),seed.y);
    if (king>.5 && seed.z<.39) colour = vec3(1.,.167,.042);
    hue = vec4(colour,alpha);
  }
`
const sparkle = `
  varying vec2 xy;
  varying vec4 hue;
  void main(){
    vec2 p = abs(xy);
    float r = dot(p,p);
    float core = 1.-smoothstep(.001,.083,r);
    float ray = exp(-22.*min(p.x,p.y)) * (1.-smoothstep(.05,.81,r));
    float glow = .26*exp(-4.1*r);
    gl_FragColor = vec4(hue.rgb,hue.a*min(1.,.81*ray + glow + core));
  }
`

/** 每个位置复用一对网格。没有临时点光源，出炸时无需重编所有房间的受光材质。 */
export function createEffects(scene: THREE.Scene, tweens: Tweens, prepare?: (group: THREE.Group) => Promise<void>): Effects {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)')
  const quad = new THREE.PlaneGeometry(2,2)
  const seeds = new Float32Array(138 * 4)
  const random = mulberry32(871531)
  for (let i=0; i<seeds.length; i+=4) {
    seeds.set([i*.599991 + random()*.13,random(),random(),random()],i)
  }
  const seed = new THREE.InstancedBufferAttribute(seeds,4)

  function emitter(warm = false) {
    const uniforms = {
      progress: {value: 0}, strength: {value: 0}, king: {value: 0},
      blessing: {value: 0}, halfSize: {value: new THREE.Vector2()},
    }
    const common = { uniforms, transparent:true, depthWrite:false, blending: THREE.AdditiveBlending }
    const ring = new THREE.Mesh(quad, new THREE.ShaderMaterial({
      ...common,
      vertexShader: `
        uniform vec2 halfSize;
        varying vec2 plane;
        void main(){
          plane = position.xy * (halfSize+1.9);
          gl_Position = projectionMatrix*modelViewMatrix*vec4(plane.x,.032,-plane.y,1.);
        }
      `,
      fragmentShader: ripple,
    }))
    const particles = new THREE.InstancedBufferGeometry()
    particles.setAttribute('position',quad.getAttribute('position'))
    particles.setIndex(quad.index)
    particles.setAttribute('seed',seed)
    const sparks = new THREE.Mesh(particles, new THREE.ShaderMaterial({
      ...common, vertexShader: glints, fragmentShader: sparkle,
    }))
    ring.frustumCulled = sparks.frustumCulled = false
    const group = new THREE.Group()
    group.name = '落牌 · 金砂'
    group.add(ring,sparks)
    if (warm) void prepare?.(group)
    let stop: (() => void) | undefined
    return (tier: number, count: number, seat?: Seat) => {
      stop?.()
      const at = seat === undefined ? {x:0,z:.1,width:2.6,height:1.32} : playFootprint(seat,count)
      group.position.set(at.x,0,at.z)
      uniforms.halfSize.value.set(at.width*.5,at.height*.5)
      const strength = tier ? Math.min((tier-3)/7,1) : .12
      uniforms.strength.value = strength
      uniforms.king.value = tier >= 1000 ? 1 : 0
      uniforms.blessing.value = tier ? 0 : 1
      uniforms.progress.value = 0
      particles.instanceCount = tier ? Math.round(40+98*strength) : 28
      if (!group.parent) scene.add(group)
      stop = tweens.add(.79 + strength*.35, t => { uniforms.progress.value = t }, {
        ease: linear, onComplete: () => group.removeFromParent(),
      })
    }
  }
  const slots = new Map<number,ReturnType<typeof emitter>>()
  if (prepare && !reduced.matches) slots.set(0, emitter(true))
  function start(tier: number, seat: Seat | undefined, count: number) {
    if (reduced.matches) return
    const id = seat ?? -1
    if (!slots.has(id)) slots.set(id,emitter())
    slots.get(id)!(tier,count,seat)
  }
  return {
    bomb(tier, seat, count = 5) { start(tier,seat,count) },
    wild(seat, count = 1) { start(0,seat,count) },
  }
}
