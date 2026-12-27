// Studio de synthèse. Une unité vaut un point du plan focal de la composition.
function studioJade(canvas, courbes) {
  const { lisse, avance, melange } = courbes
  const gl = canvas.getContext('webgl2',{alpha:false, antialias:false, preserveDrawingBuffer:true})
  if (!gl) throw Error('WebGL 2 est nécessaire pour les sculptures de Clave.')
  const programme = gl.createProgram()
  function compile(type, source) {
    const s = gl.createShader(type)
    gl.shaderSource(s, '#version 300 es\nprecision highp float;\nprecision highp int;\n'+source)
    gl.compileShader(s)
    if (!gl.getShaderParameter(s,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(s))
    gl.attachShader(programme,s)
  }
  compile(gl.VERTEX_SHADER,`
    uniform vec3 pose;
    out vec2 uv, pixel;
    void main() {
      vec2 q=vec2(gl_VertexID%2,gl_VertexID/2)*2.-1.;
      uv=q*1.52;
      pixel=pose.xy+uv*pose.z;
      gl_Position=vec4(pixel/vec2(960.,540.),0.,1.);
    }`)
  compile(gl.FRAGMENT_SHADER,`
    in vec2 uv,pixel;
    out vec4 sortie;
    uniform int objet;
    uniform vec4 decor;
    uniform vec3 angles;
    uniform vec3 pose;
    uniform vec3 teinte;
    const float pi=3.14159265;
    mat2 rot(float a){return mat2(cos(a),sin(a),-sin(a),cos(a));}
    float gauss(float x,float e){return exp(-x*x/(e*e));}
    float sat(float x){return clamp(x,0.,1.);}
    float alea(vec2 p){
      vec3 q=fract(vec3(p.xyx)*.1031);
      q+=dot(q,q.yzx+33.33);
      return fract((q.x+q.y)*q.z);
    }
    vec3 fond(){
      vec2 p=pixel/1080.;
      float t=decor.x;
      float v=.56+.25*p.y-.22*p.x+.26*cos(p.x*2.35-p.y*1.3+t*.4);
      vec3 jour=mix(vec3(.847,.889,.879),vec3(.997,.999,.988),v);
      vec3 nuit=vec3(.008,.025,.023)+vec3(.014,.104,.080)*exp(-2.2*dot(p,p));
      vec3 soie=mix(vec3(.193,.66,.55),vec3(.915,1.,.945),sat(.60+p.y*.92-.16*p.x));
      vec2 q=rot(.29*sin(t*.4)+.43)*p;
      // Reflets rasants sur plusieurs nappes courbes, avec une ombre au revers.
      for (int i=0;i<5;i++) {
        float j=float(i);
        float courbe=.26*sin(2.62*q.x+j*.69-t*.53)+.13*sin(3.83*q.x+.46*t)+.18*(j-2.);
        float d=q.y-courbe;
        float flou=.016+.032*abs(j-2.);
        float profil=gauss(d,.22)*smoothstep(-flou,flou,d);
        vec3 clair=mix(vec3(.748,1.,.922),vec3(.09,.55,.42),.5+.47*sin(q.x*4.+j));
        soie=mix(soie,clair,.644*profil);
        soie+=vec3(.12,.115,.12)*gauss(d,flou)*.62;
        soie-=vec3(.096,.057,.06)*gauss(d+.075,.09);
        nuit+=vec3(.014,.063,.050)*profil+vec3(.002,.021,.015)*gauss(d,.008);
      }
      vec3 couleur=mix(jour,nuit,decor.y);
      couleur=mix(couleur,soie,decor.z);
      couleur=mix(couleur,vec3(.008,.029,.026),decor.w);
      return couleur+(alea(floor(gl_FragCoord.xy))-.5)*.006;
    }
    float boite(vec2 p,vec2 b,float r){
      vec2 q=abs(p)-b+r;
      return length(max(q,0.))+min(0.,max(q.x,q.y))-r;
    }
    float jointure(float a,float b,float k) {
      float u=max(k-abs(a-b),0.)/k;
      return min(a,b)-u*u*k*.25;
    }
    float forme(vec2 p) {
      if(objet==2) {
        float canal=boite(p-vec2(.61,0.),vec2(.63,.219),.033);
        float dent=boite(p-vec2(.642,-.31),vec2(.12,.114),.035);
        float interieur=jointure(length(p)-.406,jointure(canal,dent,.04),.026);
        return max(length(p)-1.,-interieur);
      }
      float a=boite(p,vec2(.223,1.),.156);
      float b=boite(rot(pi/3.)*p,vec2(.223,1.),.156);
      float c=boite(rot(-pi/3.)*p,vec2(.223,1.),.156);
      return jointure(a,jointure(b,c,.102),.102);
    }
    float distanceObjet(vec3 p) {
      float d=forme(p.xy);
      float hauteur=objet==2?.172:.192;
      float rayon=objet==2?.055:.093;
      vec2 q=vec2(d,abs(p.z)-hauteur+.039*dot(p.xy,p.xy))+rayon;
      return length(max(q,0.))+min(0.,max(q.x,q.y))-rayon;
    }
    vec3 normale(vec3 p) {
      vec2 h=vec2(.0015,0.);
      return normalize(vec3(
        distanceObjet(p+h.xyy)-distanceObjet(p-h.xyy),
        distanceObjet(p+h.yxy)-distanceObjet(p-h.yxy),
        distanceObjet(p+h.yyx)-distanceObjet(p-h.yyx)));
    }
    vec3 local(vec3 p) {
      p.xy=rot(-angles.z)*p.xy;
      p.xz=rot(-angles.y)*p.xz;
      p.yz=rot(-angles.x)*p.yz;
      return p;
    }
    vec3 monde(vec3 n) {
      n.yz=rot(angles.x)*n.yz;
      n.xz=rot(angles.y)*n.xz;
      n.xy=rot(angles.z)*n.xy;
      return n;
    }
    vec3 softbox(vec3 r,float t) {
      vec3 ref=vec3(.012,.065,.052)*(.85+.5*r.y);
      float a=atan(r.x,r.z)+.37*sin(.98*t);
      float b=asin(clamp(r.y,-1.,1.));
      float tube=gauss(a+1.23,.20)+.75*gauss(a-2.27,.14);
      float tranche=gauss(b-.39*sin(2.*a)-.13,.061);
      float fenetre=smoothstep(.02,.0+ .22,abs(b+.34))*gauss(a-.97,.51);
      ref+=vec3(1.,.999,.939)*(.92*tube+.65*tranche*gauss(a+1.5,2.1)+fenetre);
      ref+=vec3(.53,1.,.88)*(.8*gauss(b+.89,.14)+.73*gauss(a+2.75,.12));
      ref+=vec3(.98,1.,1.)*.94*gauss(b-1.024,.28);
      ref+=vec3(.6,.993,.94)*.85*gauss(a-.57,.022);
      return ref;
    }
    vec4 solide() {
      vec2 q=uv;
      if(dot(q,q)>1.145) return vec4(0.);
      vec3 dir=normalize(vec3(pixel/5200.,-1.));
      vec3 r=local(dir);
      vec3 p=local(vec3(q,0.))-1.28*r;
      float pas=0.,d=0.;
      for(int i=0;i<48;i++){
        d=distanceObjet(p);
        if(d<.00044||pas>2.56) break;
        pas+=d*.925;
        p+=r*d*.925;
      }
      if(pas>2.56||d>.001) return vec4(0.);
      vec3 n=monde(normale(p));
      vec3 reflet=reflect(dir,n);
      vec3 jour=normalize(vec3(-.69,.75,.66));
      float f=pow(1.-sat(dot(n,-dir)),3.);
      float l=sat(dot(n,jour));
      float t=decor.x;
      float s=sin(1.43*t);
      vec3 ref=softbox(reflet,t);
      float bord=exp(-19.*abs(forme(p.xy)));
      float latitude=.47+.31*p.y-.22*p.x;
      float bande=gauss(.96*p.x-.47*p.y+.73*s,.34);
      float caustique=gauss(p.y-.34*p.x+.75-.29*cos(2.7*t),.20);
      vec3 vert=mix(vec3(.009,.17,.138),vec3(.05,.81,.565),sat(latitude+.07*s));
      vert*=.64+.29*n.z+.25*l;
      vert+=vec3(.087,.166,.12)*bande+vec3(.09,.43,.28)*caustique;
      vert+=vec3(.32,1.,.75)*bord*(.33+.21*l);
      vert+=ref*(.125+.68*(1.-n.z)+.46*f)+vec3(.38,1.,.91)*f*.35;
      vert+=vec3(.36,.83,.68)*gauss(p.y+p.x*.47-.72*s,.029)*.062;
      vec3 ivoire=vec3(.955,.969,.954)*(.61+.22*l+.25*n.z+.054*p.y)+.11*ref;
      vec3 jade=mix(vert,ivoire,teinte.x);
      if(objet==2){
        vec3 glace=mix(vec3(.078,.625,.493),vec3(.731,.999,.874),sat(.55+.51*p.y-.14*p.x+.31*bande));
        glace*=.58+.42*max(n.z,0.);
        glace+=ref*(.124+.81*(1.-n.z))+.22*f+.094*bord;
        jade=mix(jade,glace,.87);
      }
      jade+=.011*(alea(floor(gl_FragCoord.xy))-.5);
      return vec4(jade,teinte.y);
    }
    void main(){
      if(objet==0) sortie=vec4(fond(),1.);
      else if(objet==3) {
        vec2 q=rot(-angles.z)*(uv-vec2(.065,-.151));
        float d=forme(q);
        float ombre=.17*gauss(max(d,0.),.204)+.16*gauss(max(d,0.),.081);
        sortie=vec4(.023,.132,.105,ombre*teinte.y*teinte.z);
      } else sortie=solide();
    }`)
  gl.linkProgram(programme)
  if(!gl.getProgramParameter(programme,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(programme))
  gl.useProgram(programme)
  const u=Object.fromEntries(['pose','teinte','angles','objet','decor'].map(k=>[k,gl.getUniformLocation(programme,k)]))
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA)
  function dessine(id,x,y,taille,ax=0,ay=0,az=0,blanc=0,alpha=1,ombre=1) {
    if(alpha<=.0001 || taille<1 || Math.abs(x)>960+taille*1.5 || Math.abs(y)>540+taille*1.5) return
    gl.uniform1i(u.objet,id)
    gl.uniform3f(u.pose,x,y,taille)
    gl.uniform3f(u.angles,ax,ay,az)
    gl.uniform3f(u.teinte,blanc,alpha,ombre)
    gl.drawArrays(gl.TRIANGLE_STRIP,0,4)
  }
  function essaim(t) {
    const recul=lisse(t,.25,1.66)
    const espace=melange(1450,218,recul)
    const taille=melange(687,86,recul)
    const ouverture=lisse(t,1.23,2.12)
    const rassemble=lisse(t,3.31,4.24)
    const lancement=lisse(t,5.28,6.12)
    const liste=[]
    for(let i=-6;i<=6;i++) for(let j=-4;j<=4;j++) {
      if(!i&&!j) continue
      const phase=t*3.1-i*.62+j*.44
      const vague=Math.sin(phase)
      const bord=Math.abs(i)*.068
      const x=i*espace+(j%2)*37*recul+33*recul*Math.cos(phase*.66)
      const y=j*espace+27*recul*vague
      const dx=x+ouverture*(i<0?-1:1)*((j===0?751:0)+bord*300)
      const dy=y+ouverture*Math.sign(j)*(j===0?0:163+24*vague)
      const s=taille*(.89+.12*Math.sin(phase*.745))
      liste.push([dx+(i<0?-1:1)*rassemble*930,dy*(1+1.33*rassemble),s,
        .33*vague,.26*Math.cos(phase),.38*vague+.13*t,(i*2+j)%5===0?.12:1,1-rassemble,.88])
    }
    const a=avance(t,0,1.42)
    const x=-126*(1-a)-475*ouverture+452*lancement
    const y=-73*(1-a)+14*Math.sin(t*2.4)-32*ouverture
    const rayon=taille+191*rassemble+1880*lancement
    const star=[x,y,rayon,-.54*(1-a)+.34*rassemble-.33*lancement,
      .43*(1-a)-.46*rassemble+.72*lancement,1.19-a+1.37*rassemble+1.49*lancement,0,1,1-.42*rassemble]
    // Le motif central glisse derrière le titre, puis ressort au premier plan.
    star[0]-=475*ouverture*(1-rassemble)
    star[0]-=17*rassemble
    liste.push(star)
    for(const o of liste) dessine(3,...o)
    for(const o of liste) dessine(1,...o)
  }
  function emblème(t,fin) {
    const s=fin?t-25.98:t-5.73
    const arrivee=avance(s,0,1.54)
    const pose=lisse(s,.69,1.63)
    const sorti=fin?0:lisse(s,2.07,2.86)
    const rotation=1-arrivee
    const taille=(fin?282:402)*(1-pose)+112*pose+260*rotation
    const x=-363*pose
    const y=fin?74*pose:9*pose+344*sorti
    dessine(2,x,y,taille,.24*rotation,.9*rotation+.12*(1-pose),
      -.7*rotation-.12*(1-pose),0,lisse(s,0,.39)*(1-sorti))
  }
  return function dessiner(t){
    const nuit=lisse(t,5.71,6.15)*(1-lisse(t,8,8.74))+lisse(t,10.05,10.88)*(1-lisse(t,12.55,13.07))+lisse(t,20.44,20.84)
    const soie=lisse(t,7.88,8.74)*(1-lisse(t,9.96,10.9))
    const velours=lisse(t,10.03,10.97)*(1-lisse(t,12.5,13.1))+.63*lisse(t,20.84,21.64)
    gl.uniform4f(u.decor,t,nuit,soie,velours)
    dessine(0,0,0,720)
    if(t<5.96) essaim(t)
    if(t>=5.96 && t<8.72) emblème(t,false)
    if(t>25.98) emblème(t,true)
  }
}
