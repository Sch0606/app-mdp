// Feuillets de verre paramétriques. Chaque lame a deux bords réfractés,
// un corps teinté et un éclat dont l’angle évolue avec la caméra.
function animerVerre(canvas, reduit) {
  if (reduit) return () => {}
  const gl=canvas.getContext('webgl2',{alpha:false, antialias:false, depth:false, preserveDrawingBuffer:true})
  if (!gl) throw Error('WebGL 2 est nécessaire pour les reflets.')
  const programme=gl.createProgram()
  function compiler(type,code) {
    const shader=gl.createShader(type)
    gl.shaderSource(shader,'#version 300 es\nprecision highp float;\n'+code)
    gl.compileShader(shader)
    if(!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(shader))
    gl.attachShader(programme,shader)
  }
  compiler(gl.VERTEX_SHADER,`
    void main() {
      vec2 p = vec2(gl_VertexID == 1 ? 3. : -1.,gl_VertexID == 2 ? 3. : -1.);
      gl_Position=vec4(p,0.,1.);
    }`)
  compiler(gl.FRAGMENT_SHADER,`
    uniform vec2 taille;
    uniform float t;
    out vec4 sortie;
    const vec3 jade = vec3(.083,.78,.56);
    const vec3 givre = vec3(.68,1.,.905);
    float gauss(float d){return exp(-d*d);}
    vec3 lame(vec3 fond, float d, float x, float i, float phase) {
      float eclat = gauss((x+.86*sin(phase-.26*i)+.1*i)*3.2);
      float clair = gauss((x-.72*cos(phase*.75+.29*i))*2.);
      float l = .075 + .4*eclat + .15*clair;
      vec3 irise = mix(jade,vec3(.11,.39,.61),.38+.35*sin(phase+x*3.+i));
      vec3 verre = (.026+.39*l)*irise;
      vec3 interieur = mix(fond*.21,verre,.78)+irise*.06;
      vec3 couleur = mix(fond,interieur,smoothstep(-.001,.006,d));
      couleur += irise*(.21+1.55*l)*exp(-abs(d)*38.);
      couleur += irise*.095*gauss((d-.05)*16.);
      couleur += givre*(.05+1.07*l)*gauss((d-.001)*1080.);
      couleur += irise*(.01+.36*l)*gauss((d-.004)*510.);
      couleur += givre*(.09*l)*gauss((d-.019)*210.);
      return couleur;
    }
    void main() {
      vec2 p = gl_FragCoord.xy/taille - .5;
      float x=p.x*1.78;
      float y=p.y;
      float a=t*.49;
      float q=smoothstep(29.,30.,t);
      float r=smoothstep(18.,19.,t)-q;
      float z=1.-smoothstep(5.72,8.35,t);
      x=mix(x,-x,q);
      float u=x+.19*sin(a*.74);
      float v=y+.06*cos(.8*a)+.11*r;
      vec3 c = vec3(.009,.031,.034);
      c+=jade*.084*gauss(2.4*(x+.47))*gauss(3.1*(v-.2));
      c+=vec3(.008,.053,.069)*gauss(2.*(x-.63))*gauss(3.3*v);
      c+=jade*(.045+.15*z)*gauss(2.85*(v+.07))*gauss(1.7*(u-.1));
      float coupe = .36+.076*cos(a*.67)-.20*z+.025*q;
      for(int n=0;n<5;n++){
        float i=float(n);
        float ab=u-.29+.071*i;
        float courbe=-v-coupe+.45*ab*ab-.068*i-.088*sin(u*3.1+a*.49+i*.28);
        c=lame(c,courbe,x,i,a*.79);
      }
      for(int n=0;n<3;n++) {
        float i=float(n);
        float ab=u+.19;
        float courbe=-v-.67+.53*ab*ab-.084*i-.11*cos(a*.77+u*3.3+i*.4);
        c=lame(c,courbe,x,i+3.,a+1.4);
      }
      float centre=gauss(1.68*x)*gauss(2.36*(y-.084));
      c*=.98-.31*centre;
      c*=.94-.25*q;
      float grain=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
      sortie=vec4(c+.008*(grain-.5),1.);
    }`)
  gl.linkProgram(programme)
  if(!gl.getProgramParameter(programme,gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(programme))
  gl.useProgram(programme)
  gl.uniform2f(gl.getUniformLocation(programme,'taille'),canvas.width,canvas.height)
  const temps=gl.getUniformLocation(programme,'t')
  return t=>{
    if(t<5.4 || (t>15.72 && t<19.2) || (t>24.4 && t<29.44) || t>36.1) return
    gl.uniform1f(temps,t)
    gl.drawArrays(gl.TRIANGLES,0,3)
  }
}
