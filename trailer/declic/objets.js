// Quatre plans de studio. Les solides sont éclairés en espace objet, sans modèle externe.
export function objets(largeur) {
  const toile = document.createElement('canvas')
  toile.width = largeur
  toile.height = largeur*9/16
  const gl = toile.getContext('webgl2',{alpha:false,preserveDrawingBuffer:true})
  if (!gl) throw Error('Le rendu des objets nécessite WebGL 2.')
  const programme = gl.createProgram()
  function shader(type,corps) {
    const s = gl.createShader(type)
    gl.shaderSource(s,'#version 300 es\nprecision highp float;\n'+corps)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
    gl.attachShader(programme,s)
  }
  shader(gl.VERTEX_SHADER,`
    void main() {
      vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      gl_Position=vec4(p*2.-1.,0.,1.);
    }`)
  shader(gl.FRAGMENT_SHADER,`
    uniform sampler2D encre;
    uniform int plan;
    uniform float t, echelle;
    out vec4 sortie;
    const float pi=3.141592654, tour=6.283185307;
    float alea(vec2 p) {
      vec3 q=fract(vec3(p.xyx)*.1031);
      q+=dot(q,q.yzx+33.33);
      return fract((q.x+q.y)*q.z);
    }
    mat2 rot(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
    float carre(vec2 p,vec2 b,float r) {
      vec2 q=abs(p)-b+r;
      return length(max(q,0.))+min(0.,max(q.x,q.y))-r;
    }
    float volume(float d,float h,float r) {
      vec2 q=vec2(d,h)+r;
      return length(max(q,0.))+min(0.,max(q.x,q.y))-r;
    }
    float sature(float a){return clamp(a,0.,1.);}
    float bosse(float a,float ep){return exp(-a*a/(ep*ep));}
    float mouvement(){return 1.-pow(1.-t,3.);}
    // Cadenas à anse cylindrique et à corps en aluminium anodisé.
    vec2 serrure(vec3 p) {
      float face=volume(carre(p.xy,vec2(318.,235.),72.),abs(p.z)-91.,29.);
      float anse=length(vec2(length(vec2(p.x,max(p.y-255.-39.*(1.-mouvement()),0.)))-171.,p.z))-39.;
      anse=max(anse,175.-p.y);
      return anse<face ? vec2(anse,1.) : vec2(face,0.);
    }
    // Touches mécaniques à flancs inclinés et surface légèrement concave.
    float pas(){return 361.-27.*mouvement();}
    vec2 touche(vec3 p, out vec2 local) {
      vec2 uv=p.xy/pas();
      float rangee=round(uv.y);
      uv.x+=rangee*.325;
      vec2 id=vec2(round(uv.x),rangee);
      local=(uv-id)*pas();
      float centre=1.-step(.25,length(id));
      float pression=pow(max(0.,sin(pi*pow(t,.75))),2.);
      float rebond=smoothstep(.0,.11,t-.096*length(id)-.19);
      float haut=68.+centre*(19.-69.*pression)-21.*sin(pi*rebond);
      float z=p.z-haut;
      float taille=.405*pas() - .138*clamp(z,-115.,0.);
      float d=carre(local,vec2(taille),33.);
      float creux=10.*(1.-pow(local.x/148.,2.));
      float cap=volume(d,abs(z+70.+creux)-70.,11.);
      return vec2(min(cap,p.z+99.),centre);
    }
    vec2 scene(vec3 p){
      vec2 xy;
      if (plan==74) return serrure(p);
      return touche(p,xy);
    }
    vec3 normale(vec3 p) {
      vec2 h=vec2(.55,0.);
      return normalize(vec3(
        scene(p+h.xyy).x-scene(p-h.xyy).x,
        scene(p+h.yxy).x-scene(p-h.yxy).x,
        scene(p+h.yyx).x-scene(p-h.yyx).x));
    }
    float ombre(vec3 p,vec3 l) {
      float k=1.,s=3.;
      for(int i=0;i<20;i++) {
        float d=scene(p+s*l).x;
        k=min(k,3.6*d/s);
        s+=clamp(d,2.,55.);
        if (d<.1||s>264.) break;
      }
      return sature(k);
    }
    vec3 studio(vec3 r) {
      float a=atan(r.x,r.z);
      float y=asin(clamp(r.y,-1.,1.));
      float v=.08+.46*smoothstep(-.4,.6,y)+.14*smoothstep(.35,1.4,-y);
      v+=.83*bosse(a+1.57,.79)+.42*bosse(a-.81,.39);
      v+=.63*bosse(a+2.65,.18)+.9*bosse(a-2.37,.19);
      v+=.46*bosse(y-.58,.12)+.54*bosse(y+.86,.106);
      v-=.15*bosse(a-.12,.105)+.16*bosse(a+1.07,.05);
      return vec3(.90,.95,1.)*max(.035,v);
    }
    vec3 produit(vec2 uv) {
      bool verrou=plan==74;
      // Axe de la caméra passant par le marquage de face.
      vec3 oeil=vec3(uv,940.);
      vec3 rayon=normalize(vec3(uv/vec2(2900.),-1.));
      oeil.xy-=rayon.xy*(940.-(verrou?91.:58.))/(-rayon.z);
      if (verrou) {
        mat2 r=rot(-.24+.3*mouvement());
        oeil.xz=r*(oeil.xz-vec2(0.,91.))+vec2(0.,91.);
        rayon.xz=r*rayon.xz;
      } else {
        mat2 r=rot(-.105+.14*mouvement());
        oeil.xy=r*oeil.xy;
        rayon.xy=r*rayon.xy;
      }
      float dist=0.;
      vec2 res=vec2(0.);
      vec3 p;
      for(int i=0;i<96;i++) {
        p=oeil+dist*rayon;
        res=scene(p);
        if(res.x<.085||dist>1330.) break;
        dist+=res.x*.92;
      }
      if(dist>1330.||res.x>.15) return verrou ? vec3(.986,.987,.99) : vec3(.173,.15,.12);
      vec3 n=normale(p);
      vec3 l=normalize(vec3(-.69,.75,.93));
      vec3 r=reflect(rayon,n);
      float ao=1.;
      for(int j=1;j<=4;j++) {
        float s=pow(float(j),2.)*5.;
        ao-=max(0.,s-scene(p+n*s).x)/s*.25;
      }
      float dif=sature(dot(n,l))*ombre(p+n*.64,l);
      float bord=pow(1.-sature(dot(-rayon,n)),4.);
      float grain=alea(floor((p.xy+p.z*.11)*2.))-.5;
      if(verrou) {
        vec3 ref=studio(r);
        if(res.y>.5) return (.115+.84*ref)*ao+grain*.022;
        float reflet=bosse(p.y-.36*p.x-158.+t*145.,147.);
        float rainure=bosse(p.z+24.,1.5);
        vec3 c=vec3(.69,.78,.85)*(.63+.46*dif+.09*n.y+.038*n.x);
        c+=.11*ref+.095*reflet+.4*bord+.031*grain-.26*rainure;
        c-=.13*bosse(p.z-50.,22.)*(1.-n.z);
        return c*ao;
      }
      vec2 local;
      touche(p,local);
      vec2 id=round((p.xy-local)/pas()+vec2(.325*round(p.y/pas()),0.));
      vec2 st=(local*vec2(1.,-1.)/pas()+.5+vec2(id.x+4.,2.-id.y))/vec2(10.,6.);
      // L’appui masque les lettres de proche en proche.
      float masque=smoothstep(.22,.29,t-.096*length(id));
      vec2 z=local;
      float etoile=1.;
      for (int i=0;i<3;i++) {
        etoile=min(etoile,carre(z,vec2(8.,45.),4.3));
        z=rot(pi/3.)*z;
      }
      float eps=mix(texture(encre,st).r,1.-smoothstep(-.55,.55,etoile),masque);
      float cote=smoothstep(.23,.99,n.z);
      vec3 blanc=vec3(.99,.981,.913);
      vec3 citron=vec3(.919,.956,.374);
      vec3 c=mix(blanc,citron,res.y);
      if (p.z< -97.) c=vec3(.49,.46,.32);
      else if(res.y<.5) c=mix(c,vec3(.31,.294,.206),eps*cote);
      float satine=.058*bosse(length(r-l),.46)+.063*bosse(r.y-.52,.11);
      float lumiere=.50+.042*n.y+.126*cote+.46*dif;
      float coin=bosse(length(local)/pas()-.408,.031);
      c=(c*lumiere+satine+.033*grain+bord*.21+.008*coin)*(.35+.65*max(0.,ao));
      return c;
    }
    // Bague de combinaison, traits et chiffres gravés sur des disques coaxiaux.
    vec3 combinaison(vec2 p) {
      float rayon=length(p);
      float a=atan(p.x,p.y);
      float spin=(1.-mouvement())*.83+.017*t;
      float l=.56+.34*cos(a+1.68)+.17*cos(a*3.+t);
      float grain=alea(floor(p*1.72))-.5;
      float spec=pow(abs(cos(a+1.11-.08*t)),12.)+.72*pow(abs(cos(a-.61)),39.);
      float usinage=sin(rayon*3.49)*.012+sin(rayon*.72)*.007;
      float m=.045+.052*l+.012*grain;
      if(rayon<720.) m=.021+.068*l+.076*spec+usinage*.3+.022*grain;
      if(rayon<602.) m=.021+.053*l+.10*spec+usinage+.035*grain;
      if(rayon<494.) m=.015+.027*l+.018*spec+.014*grain;
      if(rayon<471.) {
        m=.071+.045*l+.11*spec+usinage*.56+.022*grain;
        float angle=(a+spin)/tour;
        float rang=round(angle*100.);
        float x=abs(fract(angle*100.+.5)-.5);
        float longTrait=mod(rang,10.)==0. ? 46. : mod(rang,5.)==0. ? 32. : 17.;
        float trait=(1.-smoothstep(.033,.065,x))*smoothstep(448.-longTrait,450.-longTrait,rayon)*(1.-smoothstep(447.,449.,rayon));
        m+=trait*(.42+.37*l);
        float num=floor(angle*10.+.5);
        float u=fract(angle*10.+.5)-.5;
        vec2 st=vec2((mod(num,10.)+.5+u*1.5)/10.,(5.5+(363.-rayon)/123.)/6.);
        if(abs(u)<.32 && abs(363.-rayon)<56.) m+=textureLod(encre,st,0.).r*(.39+.47*l);
      }
      if(rayon<290.) m=.016+.04*l+.018*grain;
      if(rayon<267.) m=.09+.17*spec+.11*l+.047*grain+usinage;
      if(rayon<218.) m=.029+.024*l+.059*spec+.014*grain+usinage*.4;
      if(rayon<145.) m=.01+.02*l+.075*spec*pow(rayon/145.,4.);
      float nervure=pow(.5+.5*cos((a-spin*.51)*144.),3.);
      if(rayon>504. && rayon<588.) m=(.06+.22*l+.25*spec)*(.38+.68*nervure);
      if(rayon>224. && rayon<260.) m*=.49+.51*nervure;
      for(int i=0;i<8;i++){
        float r=float[8](145.,218.,267.,290.,471.,494.,602.,720.)[i];
        m*=1.-.84*bosse(rayon-r+4.,7.);
        m+=bosse(rayon-r-2.,1.45)*(.09+.26*l+.52*spec);
      }
      vec3 c=m*vec3(.895,.969,1.08);
      if (abs(p.x)<18.-abs(rayon-500.)*.72 && rayon>496. && p.y>0.) c=vec3(.51,1.,.79);
      return c;
    }
    vec3 disque(vec2 p) {
      float r=length(p), a=atan(p.y,p.x);
      float l=pow(abs(cos(a-.56-.27*t)),9.);
      float reflet=.55*l+.47*pow(abs(cos(a+.82+.11*t)),28.);
      float phase=r*1.117+sin(a*3.-t)*.61;
      float sillon=pow(.5+.5*sin(phase),2.);
      float m=.036+.012*sin(r*.059)+.016*sillon;
      m+=reflet*(.071+.39*sillon)*smoothstep(80.,531.,r);
      m+=.011*alea(floor(p*1.5));
      vec3 mat=vec3(.92,.948,1.08)*m;
      if(r<105.) mat=vec3(1.,.142,.268)*(.94+.038*l+.035*alea(p));
      return mat;
    }
    void main(){
      vec2 uv=gl_FragCoord.xy/echelle-vec2(960.,540.);
      vec3 c;
      if(plan==116) c=combinaison(uv);
      else if(plan==130) c=disque(uv);
      else c=produit(uv);
      sortie=vec4(c,1.);
    }`)
  gl.linkProgram(programme)
  if (!gl.getProgramParameter(programme,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(programme))
  gl.useProgram(programme)
  const atlas = document.createElement('canvas')
  atlas.width = 5120
  atlas.height = 3072
  const g = atlas.getContext('2d')
  g.scale(2,2)
  g.fillStyle = '#fff'
  g.font = '600 78px Geist'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  const lignes = ['1234567890','AZERTYUIOP','QSDFGHJKLM','WXCVBN,;:!','          ']
  for (const [j,ligne] of lignes.entries()) {
    for (const [i,touche] of [...ligne].entries()) g.fillText(touche,i*256+128,j*256+132)
  }
  g.font = '600 119px Geist'
  for (let i=0;i<10;i++) g.fillText(String(i*10).padStart(2,'0'),i*256+128,1414)
  gl.bindTexture(gl.TEXTURE_2D,gl.createTexture())
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,atlas)
  gl.generateMipmap(gl.TEXTURE_2D)
  gl.uniform1f(gl.getUniformLocation(programme,'echelle'),largeur/1920)
  return (plan,t)=>{
    gl.uniform1i(gl.getUniformLocation(programme,'plan'),plan)
    gl.uniform1f(gl.getUniformLocation(programme,'t'),t)
    gl.drawArrays(gl.TRIANGLES,0,3)
    return toile
  }
}
