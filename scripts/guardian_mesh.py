"""Indexed lofts for the three moveable guardian figurines. Coordinates Y up, Z forward."""
import bpy
from math import sin, cos, pi, tau, sqrt
from mathutils import Vector as V, Euler
from mathutils.bvhtree import BVHTree

FINISH = {}
COLORS = {}


def paint(code, material='Glaze'):
    rgb = tuple(((int(code[i:i+2], 16)/255+.055)/1.055)**2.4 for i in (0,2,4))
    COLORS[code] = (material, rgb)
    return code


def finish(name, metal, rough, coating):
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    m.use_backface_culling = True
    m.diffuse_color = (1,1,1,1)
    tree = m.node_tree
    node = tree.nodes.get('Principled BSDF')
    vertex = tree.nodes.new('ShaderNodeVertexColor')
    vertex.location = (-560, 280)
    vertex.layer_name = 'Pigment'
    tree.links.new(vertex.outputs[0], node.inputs['Base Color'])
    node.inputs['Metallic'].default_value = metal
    node.inputs['Roughness'].default_value = rough
    node.inputs['Coat Weight'].default_value = coating
    node.inputs['Coat Roughness'].default_value = .21
    FINISH[name] = m


def xyz(v):
    return (v[0], -v[2], v[1])


def anchor(name, parent=None, pos=(0,0,0)):
    ob = bpy.data.objects.new(name, None)
    bpy.context.collection.objects.link(ob)
    ob.empty_display_type = 'CIRCLE'
    ob.empty_display_size = .09
    ob.location = xyz(pos)
    ob.parent = parent
    return ob


def clamp(t):
    return max(0., min(1., t))


def blend(c1, c2, strength):
    k = clamp(strength)
    return tuple(x+(y-x)*k for x,y in zip(c1, c2))


def tint(rgb, value):
    return tuple(v*value for v in rgb)


def spline(rows, steps=3):
    if steps < 2:
        return rows
    out = []
    for j in range(len(rows)-1):
        a, b = rows[max(j-1,0)], rows[j]
        c, d = rows[j+1], rows[min(len(rows)-1, j+2)]
        for i in range(steps):
            t = i/steps
            out.append(tuple(y+.5*t*((z-x)+t*((2*x-5*y+4*z-w)+t*(-x+3*y-3*z+w))) for x,y,z,w in zip(a,b,c,d)))
    return out+[rows[-1]]


class Form:
    table = False

    def __init__(self):
        self.v, self.f, self.color, self.slots = [], [], [], []

    def skin(self, color, rings, closed=False, shader=None, reverse=False):
        count, n, off = len(rings), len(rings[0]), len(self.v)
        material, rgb = COLORS[color]
        if material not in self.slots:
            self.slots.append(material)
        mat = self.slots.index(material)
        for j,ring in enumerate(rings):
            assert len(ring) == n
            for i,p in enumerate(ring):
                self.v.append(xyz(p))
                self.color.append(rgb if shader is None else shader(p, rgb, j/(count-1), i/n))
        for j in range(count if closed else count-1):
            a, b = off+j*n, off+(j+1)%count*n
            for i in range(n):
                k = (i+1)%n
                face = (a+i, a+k, b+k, b+i)
                self.f.append((face[::-1] if reverse else face,mat))

    def loft(self, c, rows, n=24, p=(0,0,0), rot=(0,0,0), steps=1, shader=None, shape=None):
        if self.table:
            n = max(7, round(n * .64))
            steps = max(1, round(steps * .68))
        matrix = Euler(rot).to_matrix()
        rings = []
        for y,rx,rz,x,z in spline(rows, steps):
            ring = []
            for j in range(n):
                a = tau*j/n
                pos = V((x+max(.0003,rx)*sin(a), y, z+max(.0003,rz)*cos(a)))
                if shape: pos = shape(pos,a)
                ring.append(V(p)+matrix@pos)
            rings.append(ring)
        self.skin(c, rings, shader=shader)

    def oval(self, c, p, r, rot=(0,0,0), n=14, shader=None):
        steps = max(4,round(n * (.313 if self.table else .5)))
        angles = [(j/steps-.5)*(pi-.001) for j in range(steps+1)]
        self.loft(c, [(r[1]*sin(a),r[0]*cos(a),r[2]*cos(a),0,0) for a in angles], n, p, rot, shader=shader)

    def line(self, c, path, width, closed=False, n=5, steps=1, shader=None, flat=1, axis=None):
        if self.table:
            n = max(4,round(n * .67))
            steps = max(1,round(steps * .68))
        sizes = width if isinstance(width,list) else [width]*len(path)
        rows = [(*p,w) for p,w in zip(path,sizes)]
        if not closed:
            rows = spline(rows,steps)
        pts = [V(v[:3]) for v in rows]
        rings = []
        u = None
        for i,p in enumerate(pts):
            t = (pts[(i+1)%len(pts) if closed else min(len(pts)-1,i+1)]-pts[i-1 if i or closed else 0]).normalized()
            if axis is not None: u = V(axis)
            if u is None or abs(u.normalized().dot(t))>.998: u = t.orthogonal()
            u = (u - u.dot(t)*t).normalized()
            v = t.cross(u)
            r = max(.0002,rows[i][3])
            rings.append([p+r*(u*cos(a*tau/n)+flat*v*sin(a*tau/n)) for a in range(n)])
        # Cover both ends of visible rod, paw and brow sections with a rolled lip.
        if not closed:
            for q, front in ((-1,False),(0,True)):
                guide = pts[q]
                axis = (guide-pts[1 if front else -2]).normalized()
                if rows[q][3] < .016: continue
                tip = [guide + (p-guide)*.17 + axis * rows[q][3]*.34 for p in rings[q]]
                rings.insert(0 if front else len(rings),tip)
        self.skin(c,rings,closed,shader)

    def ring(self, c, p, r, width, rot=(0,0,0), n=24, sides=5):
        matrix = Euler(rot).to_matrix()
        if self.table: n = max(9,round(n*.65))
        self.line(c, [V(p)+matrix@V((r[0]*sin(tau*i/n),r[1]*cos(tau*i/n),0)) for i in range(n)],width,True,n=sides)

    def disc(self, c, p, r, rot, rows, n=24, shader=None, shape=None):
        if self.table: n = max(12,round(n*.61))
        # Convex front caps, optionally shaped to follow an engraved profile.
        matrix = Euler(rot).to_matrix()
        rings = []
        for radius, height in rows:
            ring = []
            for j in range(n):
                a = j*tau/n
                pos = V((radius*r[0]*sin(a),radius*r[1]*cos(a),height))
                if shape: pos = shape(pos,a,radius)
                ring.append(V(p)+matrix@pos)
            rings.append(ring)
        self.skin(c,rings,shader=shader)

    def emit(self,name,parent,pos=(0,0,0)):
        mesh = bpy.data.meshes.new(name)
        mesh.from_pydata(self.v,[],[p for p,_ in self.f])
        for m in self.slots: mesh.materials.append(FINISH[m])
        for f,(_,i) in zip(mesh.polygons,self.f):
            f.material_index = i
            f.use_smooth = True
        color = mesh.color_attributes.new('Pigment', 'FLOAT_COLOR', 'POINT')
        for x,rgb in zip(color.data,self.color): x.color = (*rgb,1.)
        mesh.update()
        ob = bpy.data.objects.new(name,mesh)
        bpy.context.collection.objects.link(ob)
        ob.location = xyz(pos)
        ob.parent = parent
        return ob


def occlude(root, count=16):
    """Bake local contact into the pigments. Moving parts keep world lighting at runtime."""
    meshes = [o for o in root.children_recursive if o.type=='MESH' and not o.name.startswith('Lid')]
    vertices, faces = [], []
    for obj in meshes:
        offset = len(vertices)
        vertices.extend(obj.matrix_world@v.co for v in obj.data.vertices)
        faces.extend([i+offset for i in face.vertices] for face in obj.data.polygons)
    bvh = BVHTree.FromPolygons(vertices, faces)
    rays = []
    for j in range(count):
        u,phi = (j+.5)/count, j*2.39996323
        rays.append((sqrt(u)*cos(phi),sqrt(u)*sin(phi),sqrt(1-u)))
    for obj in meshes:
        mat = obj.matrix_world.to_3x3()
        paints = obj.data.color_attributes['Pigment']
        for v,pigment in zip(obj.data.vertices,paints.data):
            n = (mat@v.normal).normalized()
            tangent = n.orthogonal().normalized()
            bitangent = n.cross(tangent)
            start = obj.matrix_world@v.co+n*.0023
            amount = 0.
            for x,y,z in rays:
                dist = bvh.ray_cast(start,tangent*x+bitangent*y+n*z,.23)[3]
                if dist is not None: amount += (1-dist/.23)**1.45
            amount = min(.71, .89*amount/count)
            pigment.color = (*(v*(1-amount) for v in pigment.color[:3]),1)


def prepare_workspace():
    """Save the three pieces together, facing the artist, with their pigment visible."""
    for mesh in bpy.data.meshes:
        colors = mesh.color_attributes
        if colors.get('Pigment'):
            colors.active_color_index = colors.find('Pigment')

    # Blender 的文件浏览器会把本地目录连同缓冲区旧内容写入工程。
    # 保存公开原件前将目录改为工程相对路径，同时覆盖此前的字节。
    for screen in bpy.data.screens:
        for area in screen.areas:
            for space in area.spaces:
                if space.type == 'FILE_BROWSER' and space.params:
                    space.params.directory = b'/' * max(2, len(space.params.directory))
                    space.params.directory = b'//'

    layout = bpy.data.workspaces.get('Layout')
    screens = layout.screens if layout else bpy.data.screens
    for screen in screens:
        for area in screen.areas:
            if area.type != 'VIEW_3D':
                continue
            view = area.spaces.active
            view.lens = 51
            view.region_3d.view_perspective = 'PERSP'
            view.region_3d.view_distance = 8.8
            view.region_3d.view_location = (0, 0, 1.39)
            view.region_3d.view_rotation = V((.045,-1,.15)).to_track_quat('Z','Y')
            view.overlay.show_extras = False
            view.overlay.show_floor = False
            view.overlay.show_axis_x = False
            view.overlay.show_axis_y = False
            view.overlay.show_cursor = False
            shading = view.shading
            shading.type = 'SOLID'
            shading.light = 'STUDIO'
            shading.color_type = 'VERTEX'
            shading.background_type = 'VIEWPORT'
            shading.background_color = (.017,.034,.04)
            shading.show_cavity = True
            shading.cavity_type = 'BOTH'
            shading.show_specular_highlight = True
    guide = bpy.data.texts.get('茶叙 · 建模说明') or bpy.data.texts.new('茶叙 · 建模说明')
    guide.use_fake_user = True
    guide.clear()
    guide.write("""掼蛋 · 茶叙    茶宠原型
从左至右依次为白瓷兔望月（Player1）、青釉鸮听竹（Player2）、朱漆猫照霞（Player3）。
每个部件都使用名为 Pigment 的顶点色，包含烘焙的局部遮蔽。金工、釉面、玻璃、丝织物按材质分槽。
布局工作区用顶点色检查结构。切换材质预览可查看基础反射。游戏内环境光和细部着色由渲染器提供。

头部与眼睛、耳朵、手掌和佩饰按相对坐标保存。需要编辑旋转轴时，可在视图叠加层中显示附加物体。
眼睑形态键按 Quarter、Half、Lower、Closed 顺序闭合。单独设为 1，或在相邻两个键之间插值。
听竹的左右翼用 Spread 展开。两爪以 Fan 为父节点，纸牌由游戏根据余牌数实时生成。
出牌、观牌和抬爪由游戏驱动。输出时应保留节点名、顶点色、法线及形态键。

高精度原件保存在 art/guardians.blend。build-guardians.py 会从参数重新生成模型和精简版。
若已手工调整，请先另存为独立文件。重建时可用 GUARDIAN_OUTPUT 指定其他输出目录。
""")
