# Skin-weight transfer for the repaired one-piece skin:
#   1. raycast from each skin vertex inward (along -normal) onto the old body mesh and take the
#      barycentric weights of the hit triangle (so forearm skin takes forearm weights, hip skin
#      takes hip weights, even where the two surfaces touch);
#   2. non-hit vertices (skin folds with no surface behind) use a normal-filtered kNN blend;
#   3. Laplacian smoothing over the skin mesh graph; keep 4 weights per vertex.
import numpy as np, struct, json, scipy.sparse as sp
from scipy.spatial import cKDTree
ROOT='/workspace/chats/88750b54fa7fd0d1cf8f1807'
def load_glb(path):
    d=open(path,'rb').read(); clen,_=struct.unpack('<II',d[12:20]); j=json.loads(d[20:20+clen]); boff=20+clen+8
    CT={5121:('u1',1),5123:('<u2',2),5125:('<u4',4),5126:('<f4',4)}; NC={'SCALAR':1,'VEC2':2,'VEC3':3,'VEC4':4}
    def acc(i):
        a=j['accessors'][i]; bv=j['bufferViews'][a['bufferView']]; fmt,sz=CT[a['componentType']]; nc=NC[a['type']]
        off=boff+bv.get('byteOffset',0)+a.get('byteOffset',0)
        arr=np.frombuffer(d, dtype=fmt, count=a['count']*nc, offset=off)
        return arr.reshape(-1,nc) if nc>1 else arr
    return d,j,boff,acc
d,j,boff,acc=load_glb(f'{ROOT}/game/assets/npc_skin_solid.glb')
p=j['meshes'][0]['primitives'][0]; A=p['attributes']
P=acc(A['POSITION']).astype(np.float64); T=acc(p['indices']).reshape(-1,3).astype(np.int64); PN=acc(A['NORMAL']).astype(np.float64)
od,oj,oboff,oacc=load_glb(f'{ROOT}/game/assets/npc_anatomy_quest_full.glb')
op=oj['meshes'][0]['primitives'][0]; oA=op['attributes']
OP=oacc(oA['POSITION']).astype(np.float64); OJ=oacc(oA['JOINTS_0']).astype(np.int64); OW=oacc(oA['WEIGHTS_0']).astype(np.float64); ON=oacc(oA['NORMAL']).astype(np.float64)
OT=oacc(op['indices']).reshape(-1,3).astype(np.int64)
OD=np.zeros((len(OP),15))
for k in range(4): np.add.at(OD,(np.arange(len(OP)),OJ[:,k]),OW[:,k])
s=OD.sum(1,keepdims=True); s[s==0]=1; OD/=s
# --- 1. normal raycast onto old body
import trimesh
from trimesh.ray.ray_triangle import RayMeshIntersector
bm=trimesh.Trimesh(OP,OT,process=False)
rmi=RayMeshIntersector(bm)
nrm=PN/np.maximum(np.linalg.norm(PN,axis=1,keepdims=True),1e-9)
origins=P - nrm*0.004; dirs=-nrm
D=np.zeros((len(P),15)); hit=np.zeros(len(P),bool)
CH=1000
for a0 in range(0,len(P),CH):
    a1=min(len(P),a0+CH)
    loc,ir,it=rmi.intersects_location(origins[a0:a1],dirs[a0:a1],multiple_hits=False)
    if len(it):
        tri_pts=OP[OT[it]]
        w=trimesh.triangles.points_to_barycentric(tri_pts, loc)
        tv=OT[it]
        D[ir+a0]=np.einsum('kb,kbj->kj', w, OD[tv]); hit[ir+a0]=True
    if (a0//CH)%5==0: print('chunk',a1,'hits',int(hit.sum()),flush=True)
print('raycast hits',int(hit.sum()),'of',len(P),'misses',int((~hit).sum()))
# --- 2. fallback kNN with normal agreement for misses
if (~hit).any():
    BONE_REST=np.array([[0,0.908,0],[0,1.214,0],[0,1.53,0],[0.19,1.24,0],[0.18,0.98,0],[0.18,0.81,0.01],[-0.19,1.24,0],[-0.18,0.98,0],[-0.18,0.81,0.01],[0.1,0.67,0],[0.1,0.26,0.01],[0.1,0.04,-0.03],[-0.1,0.67,0],[-0.1,0.26,0.01],[-0.1,0.04,-0.03]])
    dom=OD.argmax(1); dall=np.linalg.norm(OP[:,None,:]-BONE_REST[None,:,:],axis=2)
    good=(dall[np.arange(len(OP)),dom] < dall.min(1)+0.14)
    tree=cKDTree(OP[good]); GD=OD[good]; GN=ON[good]
    mi=np.where(~hit)[0]; K=24
    dist,idx=tree.query(P[mi],k=K)
    agree=np.maximum(np.einsum('ij,ikj->ik', nrm[mi], GN[idx]),0.0)**2
    ww=np.exp(-(dist/0.02)**2)*agree + 1e-6*np.exp(-(dist/0.006)**2)
    Dm=np.zeros((len(mi),15))
    for q in range(K): np.add.at(Dm, np.arange(len(mi)), ww[:,q:q+1]*GD[idx[:,q]])
    D[mi]=Dm
s=D.sum(1,keepdims=True); s[s==0]=1; D/=s
np.save('/tmp/D_ray.npy', D)
# --- 3. Laplacian smoothing on welded skin positions (UV seam copies stay equal)
key=np.round(P*1e5).astype(np.int64); uq,inv=np.unique(key,axis=0,return_inverse=True); wid=inv.reshape(-1); nw=len(uq)
e=np.concatenate([T[:,[0,1]],T[:,[1,2]],T[:,[2,0]]]); e=np.concatenate([e,e[:,::-1]])
E=np.stack([wid[e[:,0]],wid[e[:,1]]],1)
adj=sp.coo_matrix((np.ones(len(E)),(E[:,0],E[:,1])),shape=(nw,nw)).tocsr(); adj.data[:]=1
deg=np.asarray(adj.sum(1)).ravel(); deg[deg==0]=1; M=sp.diags(1/deg)@adj
U=np.zeros((nw,15)); np.add.at(U,wid,D)
for _ in range(120): U=0.5*U+0.5*(M@U)   # strong diffusion: removes weight jumps between neighbouring skin vertices
D=U[wid]
idx2=np.argsort(-D,axis=1)[:,:4]; val=np.take_along_axis(D,idx2,1)
val=np.maximum(val,0); val/=np.maximum(val.sum(1,keepdims=True),1e-12)
print('dominant joint counts',dict(zip(*np.unique(idx2[:,0],return_counts=True))))
def slot(ai):
    a=j['accessors'][ai]; bv=j['bufferViews'][a['bufferView']]; return boff+bv.get('byteOffset',0)+a.get('byteOffset',0)
jo=slot(A['JOINTS_0']); wo=slot(A['WEIGHTS_0'])
ba=bytearray(d)
ba[jo:jo+idx2.astype('<u2').nbytes]=idx2.astype('<u2').tobytes()
ba[wo:wo+val.astype('<f4').nbytes]=val.astype('<f4').tobytes()
open(f'{ROOT}/game/assets/npc_skin_solid.glb','wb').write(ba)
print('patched weights (raycast)')
