// Touches en volume, construites par sections. Les coordonnées sont en pixels
// au niveau du plan de mise au point, avec l’axe vertical orienté vers le haut.
function clavier(canvas) {
  const gl = canvas.getContext('webgl2', { alpha: true, antialias: true, preserveDrawingBuffer: true })
  if (!gl) throw Error('WebGL 2 est nécessaire pour les touches de Clave.')
  const programme = gl.createProgram()
  function shader(type, source) {
    const id = gl.createShader(type)
    gl.shaderSource(id, '#version 300 es\nprecision highp float;\n' + source)
    gl.compileShader(id)
    if (!gl.getShaderParameter(id, gl.COMPILE_STATUS)) throw Error(gl.getShaderInfoLog(id))
    gl.attachShader(programme, id)
  }
  shader(gl.VERTEX_SHADER, `
    layout(location=0) in vec3 point;
    layout(location=1) in vec3 normale;
    uniform mat3 rotation;
    uniform vec4 pose;
    out vec3 N, P, local;
    void main() {
      local = point;
      P = pose.xyz + rotation * point * pose.w;
      N = rotation * normale;
      gl_Position = vec4(P.xy/vec2(960.,540.), -P.z/2400., 1.-P.z/2400.);
    }`)
  shader(gl.FRAGMENT_SHADER, `
    in vec3 N, P, local;
    uniform int matiere, glyphe;
    uniform float densite;
    uniform sampler2D encre;
    out vec4 sortie;
    float carre(vec2 p, float h, float r) {
      vec2 q = abs(p) - h + r;
      return length(max(q,0.)) + min(max(q.x,q.y),0.) - r;
    }
    void main() {
      if (matiere < 0) {
        float d = carre(local.xy,.41,.19);
        float ombre = .39 * (1.-smoothstep(-.28,.46,d));
        ombre += .32 * (1.-smoothstep(-.13,.14,d));
        sortie = vec4(.016,.123,.093,ombre*densite);
        return;
      }
      vec3 n=normalize(N), vue=normalize(vec3(0.,0.,2400.)-P);
      vec3 reflet=reflect(-vue,n);
      vec3 jour=normalize(vec3(-.48,.67,.67));
      float soleil=dot(n,jour);
      float fresnel=pow(1.-clamp(dot(n,vue),0.,1.),3.);
      float lueur=pow(max(0.,dot(reflet,normalize(vec3(-.85,.65,1.)))),12.);
      float bande=pow(max(0.,dot(reflet,normalize(vec3(.33,.9,-.21)))),21.);
      float bord=pow(max(0.,dot(reflet,normalize(vec3(.95,.12,.17)))),18.);
      float metal=pow(max(0.,dot(reflet,normalize(vec3(-.74,-.08,-.32)))),26.);
      vec3 porcelaine=vec3(.951,.981,.965);
      vec3 vert=vec3(.028,.271,.216);
      vec3 menthe=vec3(.48,.898,.78);
      bool sombre = matiere==1;
      vec3 pigment=sombre ? vert : (matiere==2 ? menthe : porcelaine);
      vec2 uv=vec2(local.x,-local.y)/(glyphe==1?.938:.83)+.5;
      float motif=texture(encre,(clamp(uv,.001,.999)+vec2(float(glyphe),0.))/vec2(4.,1.)).r;
      if(local.z>.10) pigment=mix(pigment,sombre?vec3(.66,.993,.86):vec3(.062,.252,.214),motif);
      float ambient=.72+.19*n.y+.09*n.z;
      float occlusion=.81+.19*smoothstep(-.2,.09,local.z);
      float diffuse=ambient+.225*soleil;
      vec3 couleur=pigment*diffuse*occlusion;
      couleur+=vec3(.028,.036,.034)*(1.-n.z);
      couleur+=vec3(.26,.65,.53)*(.055*max(0.,-n.y)+.085*max(0.,n.x));
      couleur+=vec3(.86,1.,.952)*(lueur*.119+bande*.66+.47*bord+.62*metal+.25*fresnel);
      // Reflets d’une boîte à lumière sur la lèvre et le chant satiné.
      float bandeau = smoothstep(.96,.998,dot(reflet,normalize(vec3(.32,-.87,.31))));
      float filet = 1.-smoothstep(.0,.015,abs(local.z+.144));
      float bordure = 1.-smoothstep(.0,.011,abs(carre(local.xy,.394,.129)));
      couleur += vec3(.79,1.,.96) * (.39*bandeau+.16*filet+.13*bordure*smoothstep(.15,.168,local.z));
      // Atténuer les hautes lumières sur la porcelaine.
      couleur=min(couleur,vec3(.86))+.14*(1.-exp(-max(couleur-.86,0.)/.14));
      couleur+=.005*(fract(sin(dot(mod(gl_FragCoord.xy,256.),vec2(12.9898,78.233)))*43758.5453)-.5);
      sortie=vec4(couleur,1.);
    }`)
  gl.linkProgram(programme)
  if (!gl.getProgramParameter(programme, gl.LINK_STATUS)) throw Error(gl.getProgramInfoLog(programme))
  gl.useProgram(programme)
  const location = name => gl.getUniformLocation(programme, name)
  const pose = location('pose'), orientation = location('rotation')
  const matiere = location('matiere'), glyphe = location('glyphe'), densite = location('densite')

  // Quatre marquages vectoriels. Le vide du C reprend la clé de assets/clave.svg.
  const motifs = document.createElement('canvas')
  motifs.width = 4096
  motifs.height = 1024
  const pinceau = motifs.getContext('2d')
  pinceau.scale(2,2)
  pinceau.fillRect(0,0,2048,512)
  pinceau.fillStyle = pinceau.strokeStyle = 'white'
  pinceau.save()
  pinceau.translate(256,256)
  for (let i=0;i<3;i++) {
    pinceau.beginPath()
    pinceau.roundRect(-23,-139,46,278,10)
    pinceau.fill()
    pinceau.rotate(Math.PI/3)
  }
  pinceau.restore()
  pinceau.translate(512,0)
  pinceau.fill(new Path2D('M418 218 Q426 218 424 210 A174 174 0 1 0 424 302 Q426 294 418 294 H393 Q388 294 388 299 V321 Q388 328 381 328 H354 Q347 328 347 321 V299 Q347 294 342 294 H316 A71 71 0 1 1 316 218 Z'))
  pinceau.translate(512,0)
  pinceau.lineCap = pinceau.lineJoin = 'round'
  pinceau.lineWidth = 31
  pinceau.stroke(new Path2D('M184 209V179A72 72 0 0 1 328 179V209 M256 277V311'))
  pinceau.beginPath()
  pinceau.roundRect(134,210,244,181,43)
  pinceau.stroke()
  pinceau.translate(512,0)
  pinceau.stroke(new Path2D('M106 106 L406 406 M93 205 Q122 180 153 169 M226 146 Q337 138 419 205 M152 266 Q185 236 215 231 M313 234 Q341 248 360 266 M211 329 Q249 298 299 329'))
  pinceau.beginPath()
  pinceau.arc(256,386,21,0,Math.PI*2)
  pinceau.fill()
  const texture = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D,texture)
  gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,motifs)
  gl.generateMipmap(gl.TEXTURE_2D)

  // Le rebord ressort légèrement au-dessus de la cuvette de chaque touche.
  const profil = [
    [.0001,.00004,.152,0], [.10,.033,.153,-.022], [.22,.072,.159,-.075],
    [.32,.111,.169,-.104], [.369,.12,.174,-.075], [.385,.126,.174,0],
    [.402,.134,.170,.43], [.415,.14,.161,.83], [.426,.145,.145,1.16],
    [.430,.148,.130,1.375], [.478,.155,-.126,1.395], [.479,.154,-.148,1.605],
    [.476,.152,-.165,2.0], [.468,.151,-.178,2.34], [.45,.147,-.187,2.9],
    [.432,.14,-.188,Math.PI], [.0001,.00004,-.188,Math.PI]
  ]
  const sections = profil.map(([taille,rayon,z,pente])=>{
    const points=[]
    for(let i=0;i<4;i++) for(let j=0;j<=24;j++){
      const a = i*Math.PI/2+j*Math.PI/48
      const x = (i===0||i===3?1:-1)*(taille-rayon)+rayon*Math.cos(a)
      const y = (i<2?1:-1)*(taille-rayon)+rayon*Math.sin(a)
      points.push([x,y,z,Math.sin(pente)*Math.cos(a),Math.sin(pente)*Math.sin(a),Math.cos(pente)])
    }
    return points
  })
  const sommets=[]
  for(let i=1;i<sections.length;i++) {
    const a=sections[i-1], b=sections[i]
    for(let j=0;j<a.length;j++) {
      const k=(j+1)%a.length
      sommets.push(...a[j],...b[j],...a[k],...a[k],...b[j],...b[k])
    }
  }
  const total=sommets.length/6
  for(const [x,y] of [[-1,-1],[1,-1],[-1,1],[1,1]]) sommets.push(x,y,0,0,0,1)
  gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(sommets),gl.STATIC_DRAW)
  for(let i=0;i<2;i++){
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i,3,gl.FLOAT,false,24,i*12)
  }
  gl.enable(gl.BLEND)
  gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ONE,gl.ONE_MINUS_SRC_ALPHA)
  function axes(x,y,z) {
    const a=Math.sin(x), b=Math.cos(x), c=Math.sin(y), d=Math.cos(y), e=Math.sin(z), f=Math.cos(z)
    return [d*f,d*e,-c,a*c*f-b*e,a*c*e+b*f,a*d,b*c*f+a*e,b*c*e-a*f,b*d]
  }
  function dessine(touches) {
    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    gl.disable(gl.DEPTH_TEST)
    gl.uniform1i(matiere,-1)
    for (const t of touches) {
      gl.uniform4f(pose,t.x+t.s*.055,t.y-t.s*(t.ombreY??.1),t.z-t.s*.18,t.s*(t.flou??1.19))
      gl.uniformMatrix3fv(orientation,false,t.sol??t.axes)
      gl.uniform1f(densite,t.ombre??.64)
      gl.drawArrays(gl.TRIANGLE_STRIP,total,4)
    }
    gl.enable(gl.DEPTH_TEST)
    for(const t of touches) {
      gl.uniform4f(pose,t.x,t.y,t.z,t.s)
      gl.uniformMatrix3fv(orientation,false,t.axes)
      gl.uniform1i(matiere,t.couleur)
      gl.uniform1i(glyphe,t.signe)
      gl.drawArrays(gl.TRIANGLES,0,total)
    }
  }
  return { axes, dessine }
}
