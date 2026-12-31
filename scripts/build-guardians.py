"""茶叙 · Lacquer, jade and porcelain guardians.
blender --background --factory-startup --python-exit-code 1 --python scripts/build-guardians.py
Rebuilds the authored Blender scene and self-contained glTF. No third-party geometry.
"""
import os
import sys
from pathlib import Path
from bisect import bisect_left
from math import pi, tau, cos, sin, sqrt, exp
import bpy
from mathutils import Euler, Vector as V

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
from guardian_mesh import Form, finish, paint, COLORS, blend, tint, anchor, occlude, clamp, spline, prepare_workspace

bpy.ops.wm.read_factory_settings(use_empty=True)
finish('Glaze', .012, .45, .17)
finish('Gilt', .805, .327, .031)
finish('Glass', .015, .248, .143)
finish('Silk', .02, .695, .02)

gold = paint('d69a42','Gilt')
brass = paint('8c4a23','Gilt')
light = paint('ffdc89','Gilt')
black = paint('201521')
line = paint('5c3028')
nose = paint('8c3730')
pink = paint('ee8574')
ivory = paint('fff0d2')
pearl = paint('fff9ef')
jade = paint('2dc5a6','Glass')
ruby = paint('c7321f','Glass')
sapphire = paint('145d91','Glass')
lacquer = paint('c73623')
oxblood = paint('7c191d')
orange = paint('dc5126')
apricot = paint('f89b47')
teal = paint('0e5257')
turquoise = paint('168b88')
sea = paint('53c3ad')
pine = paint('102d42')
indigo = paint('132749')
blue = paint('2a69a5')
coal = paint('100c18','Glass')
silk = [paint('163f77','Silk'),paint('13494a','Silk'),paint('9c1c21','Silk')]
dyes = [blue,teal,oxblood]
skull = [pearl,teal,lacquer]
gems = [sapphire,jade,ruby]
HARE, OWL, CAT = 1,2,3


def color(c):
    return COLORS[c][1]


def transform(center,rotation):
    m = Euler(rotation).to_matrix()
    return lambda x,y,z: V(center)+m@V((x,y,z))


def fade(c, factor=1, power=1, reverse=False):
    def shader(p,rgb,t,u):
        return blend(rgb, color(c), factor*((1-t if reverse else t)**power))
    return shader


def jewel(s,p,r,c,rot=(0,0,0)):
    point = transform(p,rot)
    n = 20 if Form.table else 38
    s.disc(gold,p,r,rot,[(.001,.02),(.9,.025),(1,.015),(1.08,-.017)],n)
    s.ring(light, point(0,0,.017), r, .012, rot, n)
    s.oval(c,point(0,0,.026),(r[0]*.89,r[1]*.89,min(r)*.65),rot,14 if Form.table else 22)


def plum(s, p, r, rot, petal=ivory, center=gold):
    point = transform(p,rot)
    for i in range(5):
        a = tau*i/5
        # Broad faces and a lightly hollow centre, with a five-petal outline.
        s.oval(petal,point(sin(a)*r*.58,cos(a)*r*.58,.004),(r*.39,r*.55,r*.24),
               (rot[0],rot[1],rot[2]-a),10 if Form.table or r<.08 else 14)
    s.oval(center,point(0,0,r*.15),(r*.36,)*3,n=10)


def feather(s, c, p, tip, w, outward, trim=False, shade=light):
    # A folded blade with a spine, a swept tip and a bevel around the edge.
    direction = V(tip)-V(p)
    normal = V(outward).normalized()
    right = direction.cross(normal).normalized()
    normal = right.cross(direction).normalized()
    rows = [(0,.17),(.26,.79),(.48,1),(.69,.79),(.9,.39),(1,.012)]
    rings, spine = [], []
    for t,size in rows:
        z = V(p)+direction*t+normal*(sin(t*pi)*w*.342)
        rim = size*w
        rings.append([z+normal*(.35*rim*cos(j*tau/10))+right*(rim*sin(j*tau/10)) for j in range(10)])
        spine.append(z+normal*rim*.344)
    s.skin(c, rings,shader=fade(shade,.34,2.3))
    if trim:
        s.line(gold,spine,[.0005,.011,.013,.01,.008,.0007],n=5)
        for sign in (-1,1):
            s.line(gold, [spine[i]+sign*right*w*rows[i][1]*.97-normal*w*rows[i][1]*.28 for i in range(6)],
                   [.001,.006,.009,.009,.008,.001],n=4)


# Orbital centres and clear apertures in the unscaled head, in the frontal plane.
# The outer corner rises most on the cat. The hare looks further to either side.
ORBITS = {
    HARE: (.355,.064,.090,.076,.103,.198,.047),
    OWL:  (.311,.041,.140,.131,.054,.076,.054),
    CAT:  (.292,.048,.114,.074,.152,.294,.045),
}


def eyelid(head, k, d, lens):
    # The four poses share the very same surface as the cornea and orbital rim.
    # A short margin rolls under the carved rim at rest. Aim offsets reduce while blinking.
    upper, lower = {HARE: (pearl,ivory), OWL: (ivory,ivory), CAT: (lacquer,orange)}[k]
    def pose(f):
        s = Form()
        s.slots.append('Glaze')
        for top in (True, False):
            cols = 12 if Form.table else 22
            rows = [0,.036,.093,.194,.38,.60,.82,.962,1]
            start = len(s.v)
            for j,u in enumerate(rows):
                for i in range(cols):
                    a = pi*(i+.015)/(cols-1+.03)
                    x,y = -cos(a),sin(a)
                    seam = -.19 if k==CAT else -.142
                    sign = 1 if top else -1
                    edge = (1-f)*sign*1.004 + f*(seam-sign*.032)
                    v = y*(edge*(1-u)+1.091*sign*u)
                    z = .009 + (.003 if top else 0) + .004*sin(pi*u) - .012*u**6
                    p = lens(x,v,z)
                    s.v.append((p.x,-p.z,p.y))
                    pigment = color(upper if top else lower)
                    if k==OWL: pigment=blend(pigment,color(brass),.61 if top else .47)
                    if k==CAT: pigment=blend(pigment,color(oxblood if top else ivory),.25 if top else .14)
                    if j==0: pigment = color(black)
                    elif j==1: pigment = color(line if k!=OWL else pine)
                    elif j==2: pigment = tint(pigment,.6)
                    s.color.append(pigment)
                    if i==0 or j==0: continue
                    v = start+j*cols+i
                    poly = (v-cols-1,v-cols,v,v-1)
                    s.f.append((poly if top else poly[::-1],0))
        return s
    ob = pose(0).emit(('LidL' if d<0 else 'LidR')+str(k),head)
    ob.shape_key_add(name='Basis')
    for fraction,name in ((.25,'Quarter'),(.5,'Half'),(.75,'Lower'),(1.,'Closed')):
        key = ob.shape_key_add(name=name, from_mix=False)
        key.value = 0.
        for target,p in zip(key.data,pose(fraction).v):
            target.co = p


def eye(s,head,k,d,surface):
    cx,cy,rx,ry,slant,pinch,sag = ORBITS[k]
    def lens(u,v,offset=0):
        x = d*cx+rx*u
        y = cy+slant*d*rx*u+ry*v*(1-pinch*min(1.,u*u))
        # Front of the cornea is a low cap set into the head. The rim, tear line
        # and lids follow the local slope of the porcelain, including the temples.
        h = .010 + sag*clamp(1-u*u-v*v) + offset
        return surface(x,y,h)
    # Sculpted upper and lower margin with a narrow dark inner line.
    rim = {HARE: (line,ivory,pearl), OWL: (pine,brass,ivory), CAT: (oxblood,lacquer,orange)}[k]
    rings,colors = [],[]
    count = 22 if Form.table else 48
    for r,z in [(.94,-.022),(.98,.001),(1.039,.004),(1.106,.006),(1.202,-.003),(1.336,-.036)]:
        row = []
        for i in range(count):
            u,v = sin(i*tau/count), cos(i*tau/count)
            top = .5+.5*v
            row.append(lens(r*u,r*v,z+.008*top*exp(-((r-1.107)/.115)**2)))
            pigment = blend(color(rim[2]),color(rim[0]),top**1.53)
            if r<1.05: pigment=color(black)
            elif r<1.12: pigment=blend(color(rim[0]),color(rim[1]),.72-top*.46)
            colors.append(pigment)
        rings.append(row)
    s.skin(black,rings)
    s.color[-len(colors):]=colors

    e = Form()
    origin = surface(d*cx,cy,-.025)
    colors, rings = [], []
    n = 28 if Form.table else 92
    px,py = {HARE:(.596,.685),OWL:(.581,.615),CAT:(.288,.819)}[k]
    low = [paint('45241d'),paint('98591d'),paint('153d37')][k-1]
    high = [paint('b57434'),paint('efb449'),paint('76b78a')][k-1]
    phases = [-1.,-.54,-.06,-.011,0,.036,.19,.42,.66,.90,1,1.19,1.34]
    if not Form.table: phases = sorted(phases+[-.789,-.34,.089,.29,.554,.781,.969,1.047,1.26])
    for f in phases:
        ring = []
        for i in range(n):
            a = tau*i/n
            dx,dy = sin(a),cos(a)
            baseX,baseY = -.044*d,.029
            x,y = dx*px+baseX,dy*py+baseY
            if f<=0:
                u,v = baseX+px*dx*(1.0001+f),baseY+py*dy*(1.0001+f)
                shade = blend(color(coal),color(pine),.13*clamp((-dy-.38)*1.5)*(-f))
            elif f<=1:
                u,v = (1-f)*x+f*(dx*.89-d*.022), (1-f)*y+f*(dy*.925-.006)
                shine = clamp(.38-.561*dy + .076*dx)
                shade = blend(color(low),color(high),shine)
                flame = .5+.23*sin(33*a+.36*sin(f*10+a))+.162*cos(14*a+f*4)+.107*cos(53*a-f)
                iris = (.379+.604*shine)*(.55+.82*flame)
                iris *= 1-.88*clamp((f-.794)*5)-.67*clamp((.15-f)*7)
                shade = tint(shade,iris)
                if f<.32:
                    shade = blend(shade,color(high),(.011+.114*flame)*(1-f/.32)*(.4+shine))
            else:
                r = min(1,(f-1)/.34)
                u = (.89+.185*r)*dx - d*.022*(1-r)
                v = (.925+.15*r)*dy - .006*(1-r)
                shade = tint(color(coal),.97-.3*r)
            ring.append(lens(u,v,-.017*clamp((f-1.1)/.24))-origin)
            colors.append(shade)
        rings.append(ring)
    e.skin(coal,rings)
    e.color = colors
    # Reflections come from the room's lights and image-based lighting.
    eyelid(head,k,d,lens)
    e.emit(('EyeL' if d<0 else 'EyeR')+str(k),head,origin)


def engraving(s, k, profile, shape):
    """Paint and press gilt wire onto the shaped clay before firing."""
    surface = spline(profile, 4)
    def sample(a, y, depth=0):
        low,high = surface[0],surface[-1]
        for row in surface[1:]:
            if row[0] >= y:
                high = row
                break
            low = row
        t = clamp((y-low[0])/(high[0]-low[0]))
        _, rx,rz,x,z = [v+(w-v)*t for v,w in zip(low,high)]
        return shape(V((x+(rx+depth)*sin(a),y,z+(rz+depth)*cos(a))),a)
    def brush(c, path, sign=1, relief=.003, weight=1., slices=3):
        curved = spline(path,slices)
        s.line(c,[sample(sign*a,h,relief(r) if callable(relief) else relief) for a,h,r in curved],
               [max(.0002,r*weight) for _,_,r in curved],n=5 if weight>=.8 else 4)
    if k==HARE:
        # Two unequal branches of cobalt-blue plum blossom on the white porcelain.
        for d in (-1,1):
            brush(indigo,[(3.16,-.385,.013),(2.71,-.323,.026),(2.45,-.18,.022),
                         (2.02,-.137,.018),(1.7,-.018,.013),(1.39,-.059,.002)],d)
            brush(blue,[(2.53,-.23,.013),(2.336,.03,.015),(2.36,.21,.009),
                        (2.18,.339,.0004)],d)
            brush(gold,[(2.356,.105,.011),(2.59,.19,.009),(2.72,.345,.0007)],d)
            brush(blue,[(1.93,-.09,.014),(1.904,.04,.012),(1.708,.194,.0002)],d)
            for a,y,r in ((2.306,.219,.106),(2.48,-.135,.078),(1.746,.132,.095),
                          (1.523,-.047,.054),(2.672,.298,.046)):
                point = sample(d*a,y,.007)
                plum(s,point,r,(-y*1.45,a*d,0),blue if r>.085 else light,
                     gold if r>.085 else sapphire)
            for a,y in ((2.09,.076),(2.60,.079),(1.826,-.21),(1.69,-.173),(2.74,-.23)):
                s.oval(blue,sample(a*d,y,.001),(.021,.026,.019),n=8)
            # A single flowering spray continues from the temple onto the cheek.
            brush(blue,[(1.409,-.043,.001),(1.341,-.110,.009),(1.227,-.141,.011),
                        (1.128,-.207,.004),(.97,-.192,.0003)],d,relief=.002)
            brush(blue,[(1.247,-.144,.002),(1.173,-.122,.013),(1.084,-.125,.001)],d)
            plum(s,sample(1.098*d,-.2,.003),.048,(.297,1.11*d,0),blue,light)
            for a,y,r in ((.912,-.185,.009),(1.03,-.247,.011),(.984,-.229,.006)):
                s.oval(gold,sample(a*d,y,.001),(r,)*3,n=7)
        mark = [(pi+.254*cos(a),.057+.195*sin(a),.047*sin(pi*j/16)**.81+.001)
                for j,a in enumerate(1.22+i*.25 for i in range(17))]
        brush(gold,mark,relief=.004,slices=1)
        plum(s,sample(pi+.104,.003,.006),.097,(0,pi,0),blue)
    elif k==OWL:
        # Scalloped nape. Each flight feather picks up a stripe of light along its centre.
        for layer in range(3):
            for i in range(7-layer):
                a=pi+(i-(6-layer)/2)*.37
                y=.329-layer*.19
                c=[turquoise,teal,pine][layer]
                brush(c,[(a,y+.035,.001),(a,y-.013,.053),(a,y-.11,.092),(a,y-.23,.002)],
                      relief=-.055,slices=3)
                brush(light if layer==1 else sea,[(a-.127,y-.04,.001),(a-.112,y-.14,.009),
                       (a,y-.217,.011),(a+.112,y-.14,.009),(a+.127,y-.04,.001)],
                       relief=.009,weight=.8,slices=2)
                brush(gold,[(a,y-.074,.002),(a,y-.128,.013),(a,y-.217,.001)],
                      relief=lambda r:max(.003,r*2.75),weight=.91,slices=2)
        for d in (-1,1):
            for j in range(3):
                y=.142-j*.135
                brush(sea,[(1.366,y-.075,.003),(1.571,y,.033),(1.901,y+.132,.004)],d)
    else:
        # Tiger stripes and curled, gilded clouds in the red lacquer.
        for d in (-1,1):
            for j in range(3):
                y=.342-j*.161
                a=2.64+.157*j
                brush(oxblood,[(a,y+.061,.001),(2.287,y-.06,.056),
                     (1.941,y-.063,.042),(1.49+.11*j,y-.16,.002)],d,relief=-.024)
                brush(apricot,[(a,y+.063,.001),(2.287,y-.066,.021),
                     (1.941,y-.072,.017),(1.49+.11*j,y-.168,.001)],d,relief=lambda r:max(.004,r*1.3))
            brush(oxblood,[(1.58,.095,.001),(1.37,.056,.021),(1.179,-.064,.019),
                    (1.048,-.083,.0005)],d,relief=-.009)
            brush(light,[(1.534,.112,.001),(1.335,.015,.006),(1.264,-.079,.007),
                     (1.122,-.113,.009),(1.019,-.09,.001)],d)
            brush(gold,[(1.361,-.02,.001),(1.399,-.112,.007),(1.288,-.135,.01),
                       (1.267,-.087,.008),(1.338,-.063,.006),(1.351,-.095,.001)],d)
            brush(gold,[(3.117,-.39,.002),(2.846,-.237,.012),(2.887,-.137,.011),
                       (3.02,-.142,.012),(3.023,-.207,.01),(2.962,-.209,.002)],d)
            brush(light,[(3.091,-.364,.007),(2.721,-.176,.013),(2.568,-.227,.018),
                    (2.26,-.255,.013),(2.091,-.223,.002)],d)
            brush(gold,[(2.634,-.193,.006),(2.446,-.135,.013),(2.341,-.165,.012),
                  (2.388,-.211,.009),(2.438,-.18,.001)],d)
        for j in (-1,0,1):
            brush(oxblood,[(pi+j*.539,.484,.007),(pi+j*.342,.396,.041),
                       (pi+j*.247,.213,.061),(pi+j*.176,.009+.09*abs(j),.003)],relief=-.019)
            brush(gold,[(pi+j*.539,.484,.001),(pi+j*.342,.396,.011),
                       (pi+j*.247,.213,.017),(pi+j*.176,.009+.09*abs(j),.001)],relief=lambda r:max(.003,r*2.2))


def face(s,head,k):
    owl = k == OWL
    hare = k == HARE
    coat = skull[k-1]
    profile = [(-.571,.021,.044,0,.083),(-.521,.253,.295,0,.147),(-.40,.441 if k==CAT else .464 if hare else .531,.463,0,.099),
               (-.237,.659 if not owl else .718,.561,0,.025),(-.041,.711 if hare else .743,.622,0,-.018),(.152,.693 if hare else .708,.622,0,-.038),
               (.335,.586 if hare else .603,.549,0,-.068),(.497,.435,.402,0,-.08),(.581,.226,.227,0,-.068),
               (.61,.002,.002,0,-.053)]
    cx,cy,rx,ry,*_ = ORBITS[k]
    width = 1.053 if owl else .911 if hare else .994
    def disk(x,y):
        return sqrt(((x-.32)/.369)**2 + ((y+.013)/.385)**2)
    def glaze(p,rgb,t,u):
        x,y,z = abs(p.x),p.y,p.z
        front = clamp(z*4.8)
        if k==CAT:
            rgb = blend(rgb,color(orange), .139+.193*cos(2*tau*u))
            rgb = blend(rgb,color(oxblood),.216+.149*clamp(y*4))
            edge = max(-.164+x*.056+.041*sin(8*x),.35-x*2.64)
            rgb = blend(rgb,color(ivory), clamp((edge-y)*14+.5)*front)
            rgb = blend(rgb,color(oxblood), clamp((y-.07)*2.15)*(.5+.5*cos(12*tau*u))*.54)
            # Narrow lacquer markings sweep from the outer canthus over the zygoma.
            stripe = exp(-((x-.46)/.133)**2-((y-.029-(x-.384)*.49)/.036)**2)
            rgb = blend(rgb,color(oxblood),stripe*.72*front)
            band = exp(-((x-.538)/.148)**2-((y+.038-(x-.48)*.48)/.03)**2)
            rgb = blend(rgb,color(oxblood),band*front*.44)
        elif hare:
            rgb = blend(rgb,color(blue),clamp(.105-.336*z))
            rgb = blend(rgb,color(ivory),clamp(front*.54-.4*y))
            rgb = blend(rgb,color(indigo),.094*exp(-((x-.46)/.127)**2-((y+.071)/.057)**2))
        else:
            rgb = blend(rgb,color(turquoise),clamp(.48+.35*cos(8*tau*u))*.53)
        # Fired earth in the hollows keeps the eye from floating over the face.
        orbit = exp(-((x-cx)/(rx*1.39))**2-((y-cy)/(ry*1.49))**2)
        rgb = blend(rgb,color(pine if owl else line),front*orbit*.57)
        return tint(rgb,.81+.21*t)
    def shape(p,a):
        p.x *= width
        if p.z<=0: return p
        x,y = abs(p.x),p.y
        orbit = exp(-((x-cx)/(rx*1.156))**2-((y-cy)/(ry*1.185))**2)
        relief = -.039*orbit
        if owl:
            relief -= .079*exp(-((y+.22)/.275)**2)*(1-x)
            relief += .051*exp(-((disk(x,y)-.726)/.254)**2)
        else:
            # Bridge, upper cheek, parted whisker pads and the taper below the chin.
            relief += (.201 if hare else .141)*exp(-(x/(.226 if hare else .249))**2-((y+.196)/.238)**2)
            relief += (.055 if hare else .092)*exp(-((x-.119)/.109)**2-((y+.248)/.112)**2)
            relief += .043*exp(-((x-.414)/.169)**2-((y+.097)/.132)**2)
            relief += .031*exp(-((x-cx)/.168)**2-((y-.173)/.083)**2)
            relief -= .013*exp(-(x/.034)**2-((y+.245)/.08)**2)
        p.z += relief*clamp(p.z*4)
        return p
    s.loft(coat,profile,n=72 if not owl else 55,steps=5 if not owl else 3,shader=glaze,shape=shape)
    if not Form.table: engraving(s,k,profile,shape)
    section = spline(profile,6)
    heights = [row[0] for row in section]
    def surface(x,y,z=0):
        # Sample the same section used by the skull so every ridge has a buried root.
        i = bisect_left(heights,y)
        assert 0 < i < len(section)
        a,b = section[i-1],section[i]
        t = (y-a[0])/(b[0]-a[0])
        w,h,_,cz = [v+(u-v)*t for v,u in zip(a[1:],b[1:])]
        px = x/width
        return shape(V((px,y,cz+h*sqrt(clamp(1-(px/w)**2)))),0)+V((0,0,z))
    def faceplate(x,y,z=0):
        r = disk(abs(x),y)
        return surface(x,y,z+.02+.031*exp(-((r-.67)/.21)**2)-.046*clamp((r-.949)*10))
    for d in (-1,1):
        if owl:
            # A softly scalloped facial disc catches light on its outer feathers.
            # The dark inner rays separate the two eyes without a circular spectacle frame.
            n=36 if Form.table else 100
            cheeks=[]
            paints=[]
            for r in [.039,.3,.396,.5,.61,.74,.858,.937,.991,1.053]:
                ring=[]
                for j in range(n):
                    a=tau*j/n
                    u,v=sin(a),cos(a)
                    x=max(0,.32+.369*d*r*u)
                    y=-.013+.385*r*v
                    flutes = cos(a*19+r*2.3)
                    ring.append(faceplate(d*x,y,.0036*flutes*clamp((r-.51)*4)*clamp(x*13)))
                    base=blend(color(brass),color(ivory),clamp((r-.353)*3.58))
                    # Radiating, overlapping brush strokes break up the flat ring around the eye.
                    ray = (.5+.5*cos(23*a+2.6*r+1.7*sin(5*a)))**3
                    base = blend(base,color(pine),ray*.38*clamp((.783-r)*4.8))
                    tone=blend(base,color(teal),clamp((r-.923)*11))
                    paints.append(tint(tone,(.898+.075*flutes)*(.884+.115*clamp(-v+.32))))
                cheeks.append(ring)
            s.skin(ivory,cheeks)
            s.color[-len(paints):]=paints
            for j in range(3):
                feather(s, [turquoise,teal,pine][j], (d*(.29-.037*j),.052-.13*j,.51),
                        (d*(.904-.063*j),.282-.215*j,.066),.161,(d*.44,.07,1), j==0,sea)
            brow = [(d*.035,.054,.644),(d*.127,.206,.665),(d*.31,.29,.63),
                    (d*.532,.354,.49),(d*.717,.49,.235),(d*.858,.618,.022)]
            s.line(teal,brow,[.017,.051,.059,.084,.071,.003],steps=4,n=12,shader=fade(sea,.65))
            s.line(gold,[(x,y+.018,z+[.016,.049,.062,.084,.072,.004][i]) for i,(x,y,z) in enumerate(brow)],
                   [.001,.012,.017,.02,.012,.002],steps=3,n=6)
            for j in range(3):
                a=(j-1)*.329
                path, sizes=[],[]
                steps=5 if Form.table else 9
                for t in range(steps+1):
                    f=t/steps
                    r=.584+.26*f-.056*abs(j-1)
                    path.append(faceplate(d*(.32+.369*r*sin(a+.062*f)), -.013-.385*r*cos(a),.006))
                    sizes.append(.001+.011*sin(pi*f)**1.8)
                s.line(gold,path,sizes,n=6)
        else:
            # Low orbital fold in the same glaze, arched and blended into the temple.
            brow = [(cx-.139,.128,.001),(cx-.072,.179,.016),(cx+.025,.189,.018),
                    (cx+.118,.157,.011),(cx+.152,.143,.001)]
            ridge = spline(brow,2 if Form.table else 4)
            s.line(ivory if hare else lacquer,
                   [surface(d*x,y,-.014) for x,y,r in ridge],[r for x,y,r in ridge],n=7)
        eye(s,head,k,d,faceplate if owl else surface)
    if owl:
        s.loft(gold,[(-.267,.003,.004,0,.775),(-.201,.064,.061,0,.784),(-.095,.104,.107,0,.709),
                    (.029,.083,.095,0,.62),(.087,.005,.011,0,.58)],18 if Form.table else 32,steps=2 if Form.table else 4,shader=fade(black,.941,.805,True))
        return
    scale = .827 if hare else 1
    tip=surface(0,-.155).z
    s.loft(nose if hare else line,[(-.205,.004,.006,0,tip+.014),(-.165,.063*scale,.044,0,tip+.009),
               (-.131,.085*scale,.041,0,tip),(-.116,.062*scale,.037,0,tip-.014),
               (-.109,.008,.008,0,tip-.031)],20,steps=2,shader=fade(pink if hare else nose,.54))
    for d in (-1,1):
        s.oval(line if hare else black,(d*.042*scale,-.151,tip+.041),(.016*scale,.008,.006),(.15,d*.44,d*.32),n=10)
        # A fine philtrum forks with the upper lip. Spot and whisker roots are on the pad.
        lip=spline([(0,-.185,.005),(0,-.243,.008),(.042,-.269,.007),(.109,-.283,.004),(.177,-.266,.0003)],3)
        s.line(line,[surface(d*x*scale,y,.004) for x,y,w in lip],[w for x,y,w in lip],n=5)
        for j in range(3):
            x,y=(.142+.024*j)*scale,-.201-.032*j
            s.oval(brass if hare else line,surface(d*x,y,.004),(.006,.006,.005),n=8)
        for j in range(3 if k==CAT else 2):
            x,y=(.142+.024*j)*scale,-.201-.032*j
            root=surface(d*(x-.012),y-.003,-.019)
            s.line(ivory,[root,surface(d*x,y,.007),
                          (d*.313,y+.022,root.z+.021),(d*.496,y+.039-.027*j,root.z+.003),
                          (d*(.741 if k==CAT else .574),y+.021-.066*j,root.z-.069)],
                   [.0036,.0041,.0038,.0024,.0002],n=4,steps=3)


def ears(head, ornament,k):
    for d,side in ((-1,'L'),(1,'R')):
        e = Form()
        if k==CAT:
            p = (d*.443,.282,-.069)
            rows = [(-.118,.196,.158,-d*.065,0),(-.015,.254,.211,-d*.034,0),(.135,.239,.162,d*.044,0),(.348,.155,.111,d*.137,0),
                    (.559,.057,.05,d*.2,-.022),(.608,.006,.006,d*.202,-.027)]
            def hollow(q,a):
                u=(q.x*d-.112-(q.y-.274)*.447)/max(.014,.126*(1.33-2.17*q.y))
                v=(q.y-.274)/.198
                if q.z>0: q.z -= .079*clamp(1.18-u*u-v*v)
                return q
            e.loft(lacquer,rows,n=24,steps=4,shader=fade(oxblood,.9,1.6),shape=hollow)
            # Recessed inside the raised gilt edge, a pale rose enamel well.
            def lining(t, a):
                h = .274+.198*t*cos(a)
                x = .112+(h-.274)*.447+.126*(1.33-2.17*h)*t*sin(a)
                return V((d*x,h,.217-.285*h-.047*(1-t*t)-.013*(t*sin(a))**2))
            sides = 20 if Form.table else 48
            rings = [[lining(t,i*tau/sides) for i in range(sides)]
                     for t in (.012,.33,.64,.85,.982)]
            e.line(light,rings[-1],.013,closed=True,n=7)
            e.skin(pink,rings,shader=fade(oxblood,.905,1.3,True),reverse=d<0)
            # Hinged ear tag on the visible outer side.
            if d<0:
                e.ring(light,(d*.261,.195,.076),(.059,.084),.014,(0,-.34,0),16 if Form.table else 28)
                e.oval(gold,(d*.297,.151,.10),(.032,.027,.033),n=10)
                e.oval(gold,(d*.222,.241,.106),(.032,.03,.028),n=10)
                e.oval(jade,(d*.291,.098,.104),(.044,.061,.05),n=12 if Form.table else 22)
        elif k==HARE:
            p = (d*.254,.391,-.108)
            def arch(t):
                lean = .317*t+.042*sin(t*pi) if d==-1 else .467*t+.019*sin(t*pi)
                return V((d*lean,t*(1.104 if d==-1 else 1.037),-.12*t-.32*t*t))
            # Broad flared ears with an oblique silhouette and an inset cobalt wash.
            panels = [(.0,.097),(.13,.141),(.37,.197),(.61,.196),(.82,.131),(.958,.055),(1,.001)]
            shell, lining, edges = [], [], [[],[]]
            for t,width in spline(panels,3):
                pt = arch(t)
                shell.append([pt+V((width*sin(i*tau/20),0,width*.55*cos(i*tau/20))) for i in range(20)])
                w = width*.734*min(1.,t*4+.026)
                lining.append([pt+V((w*sin(i*tau/18),0,width*(.432+.148*cos(i*tau/18)))) for i in range(18)])
                for i,sgn in enumerate([-1,1]): edges[i].append(pt+V((w*sgn,0,.433*width)))
            e.skin(pearl,shell,shader=fade(blue,.69,5))
            e.skin(blue,lining,shader=fade(indigo,.86,1.2,True))
            for rim in edges:
                e.line(gold,rim,.012,n=5)
            # Glazed inlay is tangent to the inner cobalt well along its full length.
            guide = spline(panels,3)
            for j in range(3):
                idx = range(4,13+j)
                path, sizes = [], []
                for i in idx:
                    t,w = guide[i]
                    offset = d*(j-1)*.376
                    path.append(arch(t)+V((offset*w*.734,0,w*(.432+.148*sqrt(1-offset**2))+.001)))
                    sizes.append(.0003+.009*sin(pi*(i-4)/(8+j)))
                e.line(ivory,path,sizes,n=5)
        else:
            p = (d*.44,.308,-.178)
            for j in range(3):
                feather(e, [pine,teal,turquoise][j],(0,.015*j,.081*j),
                        (d*(.35+.055*j),.536-.091*j,-.21+.091*j),.154,
                        (d*.1,-.216,1), j == 2, sea)
        e.emit(f'Ear{side}{k}',head,p)

    if k==HARE:
        # A moon crescent and a flowering hairpin.
        arc = [(.093*cos(a),.379+.128*sin(a),.419-.096*sin(a)) for a in [1.18+i*.262 for i in range(16)]]
        ornament.line(gold,arc,[.035*sin(pi*i/15)**.81+.001 for i in range(16)],n=8)
        jewel(ornament,(.057,.365,.442),(.029,.037),sapphire,(-.47,0,0))
        for j in (0,1):
            x=.476+j*.125
            plum(ornament, (x,.411-.106*j,.243-.038*j),.132-.061*j,(-.49,.685,0),blue if not j else ivory)
        tassel = Form()
        tassel.line(gold,[(0,0,0),(.089,-.092,.034),(.112,-.174,.058)],.013)
        tassel.oval(sapphire,(.111,-.181,.055),(.049,.069,.052),n=12)
        tassel.oval(gold,(.115,-.246,.055),(.043,.025,.041),n=10)
        tassel.loft(blue,[(-.443,.038,.044,.142,.076),(-.433,.067,.064,.142,.076),
                         (-.374,.057,.044,.131,.072),(-.277,.036,.036,.113,.062),
                         (-.248,.009,.011,.111,.06)],14,shader=fade(pine,.85))
        if not Form.table:
            # Individual indigo and gold threads at the bottom of the hanging ornament.
            for j in range(13):
                a = tau*j/13
                tassel.line(light if j%5==0 else blue,[(.111,-.271,.065),
                       (.141+.052*sin(a),-.39,.076+.051*cos(a)),
                       (.144+.059*sin(a),-.439,.077+.053*cos(a)),
                       (.151+.068*sin(a),-.501+.021*sin(a*4),.086+.063*cos(a))],
                       [.001,.005,.009,.0025],n=5,steps=2)
        tassel.emit('Pendant1',head,(.555,.335,.274))
    elif k==CAT:
        for d in (-1,1):
            for j in range(2):
                x = d*(.082+.112*j)
                ornament.line(gold,[(x*.55,.234,.571),(x,.362-.056*j,.49-.036*j),
                               (x*1.26,.502-.03*j,.325-.027*j),(x,.574,.081)],
                               [.0001,.028,.037-.013*j,.002],n=6,steps=3)
            plum(ornament,(d*.599,.188,.32),.083,(-.1,d*.825,0),gold,ruby)
        jewel(ornament,(0,.324,.515),(.057,.091),ruby,(-.548,0,0))
    else:
        for d in (-1,1):
            for j in (0,1):
                x = d*(.051+j*.082)
                feather(ornament, turquoise, (x,.255,.545), (x*2,.652-.045*j,.095), .077,
                        (0, .83, .69), j==0, sea)
        jewel(ornament,(0,.335,.504),(.089,.137),jade,(-.544,0,0))
        ornament.oval(gold,(0,.169,.627),(.028,.041,.06),n=10)


def tail(root,k):
    s = Form()
    if k==HARE:
        s.oval(pearl,(0,.107,-.223),(.226,.228,.219),n=22,shader=fade(ivory,.89,1,True))
        p = (0,.198,-.48)
    elif k==CAT:
        # Flame-tipped curled tail, kept above the felt throughout the gesture.
        points = [(0,.116,0),(-.397,.044,-.181),(-.703,.112,-.089),(-.923,.303,.118),
                  (-1.011,.583,.206),(-1.162,.794,.195),(-1.297,.854,.18)]
        def bands(p, rgb,t,u):
            if t>.77: return color(ivory)
            return blend(rgb, color(oxblood), (cos(t*43)*.5+.5)**2.32)
        s.line(orange,points,[.116,.144,.137,.149,.169,.114,.002],n=16,steps=4,shader=bands)
        for j in (0,1):
            s.ring(gold,(-1.026-.019*j,.608+.042*j,.207),(.168,.166),.012,(pi/2-.016,0,.333),22)
        p=(0,.176,-.449)
    else:
        for i in (-2,-1,0,1,2):
            feather(s,teal,(0,.226,0),(i*.19,.039,-.39+.063*abs(i)),.139,(0,1,-.065),i%2==0,sea)
        p=(0,.062,-.371)
    s.emit('Tail'+str(k),root,p)


def cape(s,k):
    # A drape generated from its hems: weighted folds flare outward near the bottom.
    coat = silk[k-1]
    def mantle(a,t):
        edge = clamp((abs(a-pi)-1.97)*.85)
        ripple = .035*cos(11*a+.7*t)*t*t
        y = .965-.83*t+.208*t*edge +.014*t*sin(11*a)
        r = .463+.175*t+.079*sin(t*pi)+ripple
        return V((r*1.058*sin(a),y,r*.928*cos(a)-.064))
    def brocade(p,rgb,t,u):
        relief = .644+.29*sin(t*pi)+.096*cos(tau*u*12)
        return tint(rgb,relief)
    angles = [1.10+(tau-2.2)*j/60 for j in range(61)]
    # Double the edge inward to close the section rather than spanning the open chest.
    def wedge(t):
        edge = [mantle(a,t) for a in angles]
        return edge + [V((v.x*.926,v.y,v.z*.92)) for v in edge[::-1]]
    s.skin(coat,[wedge(t) for t in [1,.937,.852,.716,.579,.404,.21,.076,0]],shader=brocade)
    for t in (1,.923):
        s.line(gold,[mantle(a,t) for a in angles],.014 if t==1 else .006,n=5)
    for a in (angles[0],angles[-1]):
        s.line(light,[mantle(a,i/12) for i in range(13)],.013)
    # Inlaid repeating cloud motif, with a teardrop at the back.
    for i in range(9):
        theta = 1.37+(tau-2.74)*i/8
        row = []
        for j in range(13):
            a = j*tau/12
            v = mantle(theta+.133*sin(a)**3,.637-.16*cos(a))
            row.append((v.x*1.015,v.y,v.z*1.015))
        s.line(gold,row,.009,n=4)
    jewel(s,(0,.708,-.611),(.095,.10),gems[k-1],(.11,pi,0))

def owl_wing(root,d,side):
    # Two shingled rows. Each primary stays attached at its base while the
    # outer edge sweeps into a fan. Both shapes use identical indexed loops.
    def shape(opened):
        wing = Form()
        for j in range(7):
            t = j/6
            joint = (-d*.052,.064-t*.129,.189-t*.47)
            if opened:
                tip = (d*(1.147-.635*t*t),.292-.94*t+.057*sin(pi*t),.191-.59*t)
                face = (d*.136,.137,1)
            else:
                tip = (d*(.388-.238*t**1.75),-.635+.211*t-.088*sin(pi*t),.287-.92*t)
                face = (d*.963,.234,.265-.64*t)
            feather(wing,[teal,turquoise,pine,teal,turquoise,pine,teal][j],joint,tip,
                    .138 if opened else .136,face,j in (0,3,6),sea)
        for j in range(4):
            t=j/3
            joint = (-d*.038,.051-t*.09,.192-.307*t)
            if opened:
                tip = (d*(.672-.296*t*t),.224-.658*t,.232-.242*t)
                face = (d*.13,-.045,1)
            else:
                tip = (d*(.424-.148*t),-.354+.133*t,.241-.683*t)
                face = (d*.87,.161,.211-.434*t)
            feather(wing,[sea,turquoise,teal,turquoise][j],joint,tip,.156,face,j in (0,2),jade)
        return wing
    ob = shape(False).emit('Wing'+side+'2',root,(d*.448,.803,-.173))
    ob.shape_key_add(name='Basis')
    spread = ob.shape_key_add(name='Spread',from_mix=False)
    spread.value = 0.
    for target,p in zip(spread.data,shape(True).v): target.co = p


def paw(s, k, origin=(0,0,0), foot=False):
    # Sculpt the heel, palm and curled toes as one surface. Shallow grooves
    # shape the toes instead of attaching three round beads to the tip.
    if foot:
        profile = [(-.238,.002,.002,.139),(-.197,.106,.077,.124),
                   (-.089,.167,.104,.124),(.052,.185,.112,.118),
                   (.133,.179,.101,.112),(.225,.161,.071,.092),
                   (.275,.128,.043,.083),(.303,.003,.002,.074)]
    else:
        profile = [(-.244,.002,.002,-.012),(-.211,.092,.082,-.018),
                   (-.118,.132,.106,-.018),(-.029,.144,.105,-.023),
                   (.033,.137,.091,-.024),(.096,.124,.065,-.020),
                   (.123,.097,.05,-.008),(.142,.002,.002,.012)]
    n = 22 if Form.table else 32
    centre = V(origin)
    rings = []
    hand = not foot
    spread = .083 if hand else .116
    for z, width, height, y in spline(profile, 1 if Form.table else 2):
        ring = []
        for j in range(n):
            a = tau*j/n
            x = width*sin(a)
            crest = cos(a)
            groove = exp(-((abs(x)-spread*.46)/(.104*spread))**2)
            toes = clamp((z-(.032 if hand else .131))/(.087 if hand else .13))
            dip = (.011 if hand else .015)*toes*groove*max(0,crest)
            tip = z - (.008 if hand else .016)*toes*(abs(x)/max(width,.001))**2
            ring.append(centre+V((x,y + height*crest - dip,tip)))
        rings.append(ring)
    def glaze(p, pigment, t, _):
        x,y,z = p - centre
        highlight = clamp((t-.39)*2.2)
        pigment = blend(pigment,color(light if k==OWL else pearl),.27*highlight)
        # Pads are painted into the underside of the cat's curled forepaw.
        if k==CAT and not foot and y<-.053:
            pad = exp(-((x/.094)**2 + ((z+.077)/.073)**2)*1.84)
            pigment = blend(pigment,color(pink),.81*pad*clamp((-y-.053)*28))
        return tint(pigment,.94 + .06*clamp(.67+6*y))
    s.skin(gold if k==OWL else ivory,rings,shader=glaze,reverse=True)


def breast(s, k, torso):
    """Fired-glaze inset. Both the rolled lip and the relief follow the actual curved chest."""
    profile = spline(torso, 6)
    def surface(x, y, offset=0.):
        for a,b in zip(profile,profile[1:]):
            if a[0] <= y <= b[0]:
                u = (y-a[0])/(b[0]-a[0])
                rx,rz,_,cz = (v+(w-v)*u for v,w in zip(a[1:],b[1:]))
                z = cz + rz*sqrt(max(.001,1-(x/rx)**2))
                r2 = (x/.403)**2 + ((y-.466)/.367)**2
                return V((x,y,z+.018+.036*(1-r2)+offset))
        raise ValueError("Outside of the fitted chest")

    n = 24 if Form.table else 46
    def ring(r, z=0.):
        return [surface(.403*r*sin(a*tau/n), .466+.367*r*cos(a*tau/n), z) for a in range(n)]
    s.skin(ivory,[ring(t) for t in (.001,.22,.43,.58,.72,.85,.949)] +
           [ring(.981,-.003),ring(1.,-.017),ring(.987,-.071)],
           shader=fade(pearl,.58,1,True))
    s.line(gold,ring(.96,-.002),.011,closed=True,n=7)
    if not Form.table:
        s.line(dyes[k-1],ring(.893),.004,closed=True,n=5)

    # A filigree stroke holds a varying width and a point at each end.
    def stroke(c, xy, widths, steps=3, height=.007):
        path = spline([(x,y,w) for (x,y),w in zip(xy,widths)], 2 if Form.table else steps)
        s.line(c,[surface(x,y,height) for x,y,_ in path],[v[2] for v in path],n=7)
    if k==HARE:
        # Gilt moon rising behind a painted cobalt plum branch.
        arc = [(.157*sin(a)-.019,.472+.169*cos(a)) for a in [-.06-j*3.91/24 for j in range(25)]]
        s.line(gold,[surface(x,y,.01) for x,y in arc],
               [.001+.022*sin(j*pi/24)**1.33 for j in range(25)],n=9)
        stroke(indigo, [(-.149,.222),(-.096,.327),(.013,.398),(.058,.521),(.201,.607)],
               [.003,.013,.014,.009,.001],4,.016)
        stroke(blue, [(.011,.4),(.154,.449),(.217,.519)], [.012,.009,.001])
        stroke(blue, [(-.066,.344),(-.036,.435),(-.064,.504)], [.009,.009,.001])
        for x,y,r in [(.086,.528,.069),(-.04,.437,.049),(.163,.448,.034)]:
            plum(s, surface(x,y,.018),r,(-.11,x*1.4,-.08),blue,gold)
    elif k==OWL:
        # Each rank of feathers is offset by one half-feather.
        for row,count in enumerate([3,4,3,2,1]):
            y = .63-row*.087
            for j in range(count):
                mid = (j-(count-1)*.5)*.136
                outline = [(mid-.067,y),(mid-.049,y-.044),(mid,y-.088),(mid+.049,y-.044),(mid+.067,y)]
                stroke(gold,outline,[.002,.011,.012,.011,.002],3,.008)
                stroke(turquoise if (row+j)%3 else teal,
                       [(mid-.043,y-.004),(mid,y-.041),(mid+.043,y-.004)],
                       [.001,.017,.001],3,.007)
    else:
        # Low sun and vermilion scrolls, echoing the flame at the tail.
        s.disc(lacquer,surface(.056,.501,.002),(.105,.103),(0,.102,0),
               [(.002,.021),(.54,.019),(.942,.014),(1.,.006),(.97,-.037)],30,shader=fade(apricot,.73,1,True))
        sun = [surface(.056+.104*sin(i*tau/n),.501+.103*cos(i*tau/n),.013) for i in range(n)]
        s.line(gold,sun,.008,closed=True,n=6)
        stroke(oxblood,[(-.252,.409),(-.183,.467),(-.125,.41),(-.167,.384),(-.219,.371),
                       (-.22,.331),(-.15,.322),(-.014,.37),(.124,.369),(.183,.43),(.246,.421)],
               [.002,.013,.012,.01,.013,.012,.014,.019,.015,.012,.001],4,.01)
        stroke(gold,[(-.169,.29),(-.09,.309),(.016,.334),(.165,.315),(.229,.364)],
               [.001,.009,.012,.01,.001],4)
        stroke(lacquer,[(-.102,.241),(-.019,.277),(.073,.26),(.119,.276)],
               [.001,.012,.008,.001])
        for x,y in [(-.157,.593),(-.21,.541),(.202,.532)]:
            s.oval(gold,surface(x,y,.014),(.014,.018,.012),n=10)


def body(root,k):
    s = Form()
    base = skull[k-1]
    torso = [(.019,.01,.009,0,0),(.026,.428,.398,0,.018),(.151,.546,.483,0,-.057),
             (.389,.578,.503,0,-.039),(.658,.526,.482,0,0),(.839,.47,.417,0,.026),
             (1.016,.425,.374,0,0),(1.158,.331,.292,0,.029),(1.26,.009,.011,0,.037)]
    s.loft(base, torso, n=30,steps=2,shader=fade(pine if k==OWL else dyes[k-1],.52,3,True))
    breast(s,k,torso)
    if k==OWL:
        for d,side in [(-1,'L'),(1,'R')]:
            owl_wing(root,d,side)
    else:
        cape(s,k)
    for d in (-1,1):
        # Hind legs still overlap the torso, with a continuous sculpted foot.
        s.oval(base,(d*.394,.252,-.006),(.234,.244,.273),n=14 if Form.table else 16)
        paw(s,k,(d*.394,0,.31),foot=True)
        # A shallow setting in a sloped shoulder keeps the pivot inside the sleeve.
        s.oval(base,(d*.503,.739,.145),(.181,.182,.215),(.18,-.08*d,.31*d),n=16)
        s.oval(gold,(d*.644,.725,.155),(.058,.104,.116),n=11 if Form.table else 14)
        # The wrist is a separate pivot, allowing the fan to extend without gaps.
        limb = Form()
        origin=V((d*.567,.702,.156))
        path=[V(pt)-origin for pt in [(d*.556,.717,.139),(d*.609,.641,.31),(d*.577,.568,.501),
                (d*.515,.489,.664),(d*.467,.475,.739)]]
        limb.line(base,path,[.166,.171,.143,.131,.122],n=18,steps=3,shader=fade(ivory,.34,2))
        limb.oval(ivory if k==CAT else base,path[-1],(.126,.123,.129),n=14)
        for z in (.569,.635):
            limb.ring(gold,V((d*(.553-(z-.58)*.365),.529-(z-.58)*.421,z))-origin,
                   (.151,.146),.018,(.423,-d*.382,0),n=20)
        limb.emit(('ArmL' if d<0 else 'ArmR')+str(k),root,origin)
        if k==HARE:
            plum(s,(d*.731,.746,.182),.106,(0,d*pi/2,0),ivory,light)
    # Layered silk folds and a tiny suspended bell on a gilt collar.
    for i,(h,r) in enumerate(((.886,.52),(.948,.5),(1.005,.476))):
        s.ring(silk[k-1],(0,h,.018),(r,r*.908),.069,(pi/2+.06*cos(i*pi),0,0),32,8)
    for h,r in ((.855,.572),(.996,.551)):
        s.ring(gold,(0,h,.011),(r,r*.918),.016,(pi/2,0,0),32)
    jewel(s,(0,.911,.533),(.128,.095),gems[k-1])
    for i in [-3,-2,-1,1,2,3]:
        theta = i*.333
        s.oval(ivory,(.568*sin(theta),.931,.528*cos(theta)),(.031,)*3,n=12 if Form.table else 18)
        if not Form.table:
            # Gilt settings around the six porcelain beads.
            s.ring(gold,(.561*sin(theta),.931,.524*cos(theta)),(.036,.036),.007,(0,theta,0),18)
    s.emit('Body'+str(k),root)
    bell = Form()
    bell.ring(gold,(0,0,0),(.027,.052),.01,n=12)
    bell.oval(gold,(0,-.09,0),(.072,.073,.072),n=12)
    bell.ring(light,(0,-.114,0),(.073,.072),.01,(pi/2,0,0),14)
    bell.oval(black,(0,-.129,.062),(.012,.031,.008),n=8)
    bell.emit('Bell'+str(k),root,(0,.802,.553))

    # Both hands pivot with the fan. The fingertips hug the extreme cards.
    fan = anchor('Fan'+str(k),root,(0,.562,.877))
    for d,name in [(-1,'Left'),(1,'Right')]:
        s = Form()
        paw(s,k)
        s.emit(name+str(k),fan,(d*.416,-.065,.01))
    tail(root,k)


def build(k):
    root = anchor('Player'+str(k),None,((k-2)*3.21,0,0))
    body(root,k)
    head = anchor('Head'+str(k),root,(0,1.527,.082 if k!=OWL else .067))
    # Keep the neck inside the collar and the ears identifiable at table distance.
    head.scale = [(.833,.862,.851),(.886,.888,.883),(.827,.859,.845)][k-1]
    s = Form()
    face(s,head,k)
    ears(head,s,k)
    s.emit('Mask'+str(k),head)
    bpy.context.view_layer.update()
    if PASSES: occlude(root,PASSES)
    return root


PASSES = int(os.getenv('GUARDIAN_AO','32'))
out = Path(os.getenv('GUARDIAN_OUTPUT',ROOT))
editable = out/'art/guardians.blend'
models = out/'public/models'
for folder in (editable.parent,models): folder.mkdir(parents=True,exist_ok=True)
bpy.context.preferences.filepaths.save_version = 0


def export(filename, table):
    Form.table = table
    for k in (HARE,OWL,CAT):
        build(k)
    bpy.context.view_layer.update()
    if not table:
        prepare_workspace()
        bpy.ops.wm.save_as_mainfile(filepath=str(editable),compress=True)
    path = models/filename
    bpy.ops.export_scene.gltf(filepath=str(path),export_format='GLB',
        export_vertex_color='ACTIVE',export_all_vertex_colors=False,export_animations=False,
        export_yup=True,export_morph=True,export_morph_normal=True,export_cameras=False,export_lights=False)
    print(filename,'Triangles:',sum(len(m.loop_triangles) for m in bpy.data.meshes),'bytes:',path.stat().st_size)


# Generate both levels directly from the profiles. Preserve mobile eyelids and joint names.
export('guardians-detail.glb',False)
for obj in list(bpy.context.scene.objects):
    bpy.data.objects.remove(obj,do_unlink=True)
for mesh in list(bpy.data.meshes):
    if not mesh.users:
        bpy.data.meshes.remove(mesh)
export('guardians.glb',True)
