// Canopée en trois dimensions. Une première passe depuis le soleil calcule
// les ombres des feuilles les unes sur les autres, la seconde suit la caméra.
export function feuillage(largeur) {
  const toile = document.createElement('canvas')
  toile.width = largeur
  toile.height = largeur*9/16
  const gl = toile.getContext('webgl2',{alpha:false,antialias:true,preserveDrawingBuffer:true})
  const prog = gl.createProgram()
  function shader(type,corps) {
    const s = gl.createShader(type)
    gl.shaderSource(s,'#version 300 es\nprecision highp float;\nprecision highp int;\n'+corps)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
    gl.attachShader(prog,s)
  }
  shader(gl.VERTEX_SHADER,`
    layout(location=0) in vec2 uv;
    layout(location=1) in vec4 pied;
    layout(location=2) in vec4 forme;
    out vec2 coord;
    out vec3 monde, ombre;
    out float variete;
    out vec3 normale;
    uniform int passe;
    uniform float t;
    void main() {
      float u=uv.x, v=uv.y;
      float taille=forme.x;
      float largeur=taille*forme.y*pow(max(0.,sin(u*3.141593)),.79);
      float vent=sin(t*3.2+pied.x*.007+pied.y*.009+forme.z);
      float a=pied.w+.034*vent*u;
      vec2 axe=vec2(cos(a),sin(a));
      float cote=v*largeur+taille*u*u*.085*forme.z;
      vec2 xy=pied.xy+axe*taille*u+vec2(-axe.y,axe.x)*cote;
      float z=pied.z+taille*(.308*sin(3.43*u)+u*(.21*forme.z+.052*vent));
      z+=largeur*(forme.z*v*.48+abs(v)*.23-v*v*.30);
      monde=vec3(xy,z);
      float pente=1.056*cos(3.43*u)+.21*forme.z+.052*vent;
      float angleV=.48*forme.z+.23*sign(v)-.6*v;
      normale=normalize(vec3(-axe*pente-vec2(-axe.y,axe.x)*angleV,1.));
      variete=forme.w;
      coord=uv;
      vec2 projection=(xy-vec2(-.81,.69)*z)/vec2(1510.,1040.);
      float profondeur=(400.-z)/610.;
      ombre=vec3(.5+.5*projection,profondeur);
      vec2 camera=xy-vec2(-25.,27.)*(t-.5);
      float angle=.035*(t-.5);
      camera=mat2(cos(angle),sin(angle),-sin(angle),cos(angle))*camera;
      camera/=vec2(960.,540.)*(1.-(z-117.)/2450.)*(1.025-.056*t);
      gl_Position=vec4(passe==0 ? projection : camera,profondeur*2.-1.,1.);
    }`)
  shader(gl.FRAGMENT_SHADER,`
    uniform highp sampler2DShadow carte;
    uniform int passe;
    in vec3 monde, ombre;
    in vec2 coord;
    in float variete;
    in vec3 normale;
    out vec4 sortie;
    float alea(vec2 p) {
      vec3 q=fract(vec3(p.xyx)*.1031);
      q+=dot(q,q.yzx+33.33);
      return fract((q.x+q.y)*q.z);
    }
    float bruit(vec2 p) {
      vec2 i=floor(p), f=fract(p);
      f=f*f*(3.-2.*f);
      return mix(mix(alea(i),alea(i+vec2(1.,0.)),f.x),
                 mix(alea(i+vec2(0.,1.)),alea(i+1.),f.x),f.y);
    }
    void main() {
      float u=coord.x, v=abs(coord.y);
      if (v>1.-.031*fract(u*31.)) discard;
      if (passe==0) { sortie=vec4(0.); return; }
      vec3 n=normalize(normale);
      float grain=bruit(monde.xy*.17)+.52*bruit(monde.xy*.87)-.76;
      float nervure=abs(fract(u*10.4-v*.91-v*v*.39+.063*grain)-.5);
      float secondaire=.5+.5*sin(u*65.35-v*5.7-v*v*2.45);
      n.xy+=.078*grain+.085*(secondaire-.5);
      vec3 l=normalize(vec3(-.81,.69,1.));
      vec3 h=normalize(l+vec3(0.,0.,1.));
      float soleil=0.;
      for(int i=0;i<8;i++){
        float a=float(i)*2.3999;
        vec2 d=vec2(cos(a),sin(a))*sqrt(float(i))*.00055;
        soleil+=texture(carte,ombre+vec3(d,-.003))*.125;
      }
      float couvert=bruit(monde.xy*.0024)+.44*bruit(monde.xy*.008);
      soleil*=.18+.82*smoothstep(.32,1.02,couvert);
      float diff=max(0.,dot(n,l));
      float spec=pow(max(0.,dot(n,h)),26.);
      float reflets=pow(max(0.,dot(n,h)),9.);
      vec3 c=mix(vec3(.033,.18,.137),vec3(.408,.552,.16),variete);
      if(variete>.96) c=mix(c,vec3(.82,.61,.233),(variete-.96)*18.);
      c*=.81+.22*u+.23*grain+.096*secondaire+.16*pow(v,4.);
      c+=vec3(.124,.12,.064)*((1.-smoothstep(.0,.034,nervure))*.48+(1.-smoothstep(.0,.038,v)));
      float ao=smoothstep(-85.,266.,monde.z);
      c*=vec3(.15,.23,.27)+vec3(.22,.31,.31)*ao+soleil*diff*vec3(1.05,.92,.72);
      c+=soleil*(.18*spec+.071*reflets)*vec3(.88,.98,1.);
      c*=1.-.30*dot(monde.xy/1150.,monde.xy/1150.);
      sortie=vec4(c,1.);
    }`)
  gl.linkProgram(prog)
  if(!gl.getProgramParameter(prog,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(prog))
  gl.useProgram(prog)
  const sommets=[],plantes=[]
  for(let i=0;i<20;i++) for(let j=-3;j<3;j++) {
    for(const [x,y] of [[0,0],[1,0],[0,1],[1,0],[1,1],[0,1]]) {
      sommets.push((i+x)/20,(j+y)/3)
    }
  }
  let etat=823071
  const alea=()=> (etat=etat*16807%2147483647)/2147483647
  for(let i=0;i<1580;i++) {
    const x=alea()*2600-1300,y=alea()*1790-895
    const z=185*alea()+24*Math.sin(x/73+y/122)
    const longueur=64+74*alea(),vert=alea(),angle=alea()*6.28
    for(let j=0;j<6;j++) {
      plantes.push(x,y,z,angle+j*2.40+.21*alea(),longueur*(.63+.61*alea()),
        .17+.14*alea(),alea()*2-1,vert*.86+.14*alea())
    }
  }
  function tampon(donnees) {
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(donnees),gl.STATIC_DRAW)
  }
  tampon(sommets)
  gl.enableVertexAttribArray(0)
  gl.vertexAttribPointer(0,2,gl.FLOAT,false,0,0)
  tampon(plantes)
  for(const i of [1,2]) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i,4,gl.FLOAT,false,32,(i-1)*16)
    gl.vertexAttribDivisor(i,1)
  }
  const taille = largeur>=1920 ? 4096 : 2048
  const cible=gl.createFramebuffer()
  const profondeur=gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D,profondeur)
  gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT24,taille,taille)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE)
  gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  gl.bindFramebuffer(gl.FRAMEBUFFER,cible)
  gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,profondeur,0)
  gl.drawBuffers([gl.NONE])
  gl.readBuffer(gl.NONE)
  gl.enable(gl.DEPTH_TEST)
  gl.clearColor(.021,.051,.035,1)
  return t=>{
    gl.uniform1f(gl.getUniformLocation(prog,'t'),t)
    for (const passe of [0,1]) {
      gl.uniform1i(gl.getUniformLocation(prog,'passe'),passe)
      gl.bindFramebuffer(gl.FRAMEBUFFER,passe ? null : cible)
      gl.bindTexture(gl.TEXTURE_2D,passe ? profondeur : null)
      gl.viewport(0,0,passe?largeur:taille,passe?toile.height:taille)
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
      gl.drawArraysInstanced(gl.TRIANGLES,0,sommets.length/2,plantes.length/8)
    }
    return toile
  }
}
