import * as THREE from 'three'

/** 下载完成前显示的三只轻量茶宠。沿用正式模型的持牌枢轴。 */
export function makeStandbyGuardians(): THREE.Group {
  const trio = new THREE.Group()
  trio.name = '茶宠 · 临时模型'
  const orb = new THREE.SphereGeometry(1, 12, 8)
  const tip = new THREE.ConeGeometry(1, 1, 9)
  const finish = (color: number, roughness = .58) => new THREE.MeshStandardMaterial({color, roughness})
  const ivory = finish(0xf4e6c9)
  const brass = finish(0xb77d31,.43)
  const ink = finish(0x29202a,.38)
  const blue = finish(0x234f77)
  const jade = finish(0x19766c)
  const lacquer = finish(0xa83423)
  const attach = (parent: THREE.Object3D, name: string, x: number, y: number, z: number) => {
    const pivot = new THREE.Group()
    pivot.name = name
    pivot.position.set(x,y,z)
    parent.add(pivot)
    return pivot
  }
  const shape = (parent: THREE.Object3D, material: THREE.Material, x: number, y: number, z: number,
    sx: number, sy: number, sz: number, geometry: THREE.BufferGeometry = orb) => {
    const mesh = new THREE.Mesh(geometry,material)
    mesh.position.set(x,y,z)
    mesh.scale.set(sx,sy,sz)
    parent.add(mesh)
    return mesh
  }

  for (const seat of [1,2,3]) {
    const body = [blue,jade,lacquer][seat-1]
    const mask = [ivory,jade,lacquer][seat-1]
    const root = attach(trio,'Player'+seat,0,0,0)
    shape(root,body,0,.57,0,.52,.56,.41)
    shape(root,ivory,0,.49,.26,.31,.32,.19)
    shape(root,brass,0,1.02,.035,.43,.082,.35)
    const head = attach(root,'Head'+seat,0,1.45,.065)
    shape(head,mask,0,0,0,.56,.41,.44)
    const fan = attach(root,'Fan'+seat,0,.562,.877)
    for (const side of [-1,1]) {
      const hand = attach(fan,(side < 0 ? 'Left' : 'Right')+seat,side*.416,-.065,.01)
      shape(hand,seat===2 ? brass : ivory,0,-.035,-.057,.138,.103,.18)
      shape(root,body,side*.49,.59,.422,.133,.169,.30).rotation.x = -.51
      shape(root,seat===2 ? brass : ivory,side*.345,.103,.321,.17,.099,.23)
      const ear = attach(head,(side < 0 ? 'EarL' : 'EarR')+seat,side*.31,.30,-.05)
      ear.rotation.z = -side*.28
      if (seat===1) {
        shape(ear,ivory,0,.33,0,.139,.435,.092)
        shape(ear,blue,0,.36,.058,.071,.34,.032)
      } else {
        shape(ear,mask,0,.15,0,.21,.37,.154,tip)
      }
      if (seat===2) {
        shape(head,ivory,side*.218,-.016,.354,.212,.193,.105)
        shape(head,brass,side*.199,.012,.449,.091,.086,.039)
      }
      shape(head,ink,side*.237,.026,seat===2 ? .477 : .382,.055,.062,.029)
      if (seat!==2) shape(head,ivory,side*.113,-.137,.338,.167,.103,.13)
    }
    if (seat===2) shape(head,brass,0,-.079,.461,.083,.164,.06,tip).rotation.x = Math.PI
    else shape(head,ink,0,-.085,.461,.06,.032,.024)
    if (seat===3) shape(root,lacquer,.5,.35,-.28,.154,.38,.14).rotation.z = -.51
  }
  return trio
}
