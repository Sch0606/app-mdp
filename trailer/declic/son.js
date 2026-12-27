// Le nombre d’images jusqu’au prochain plan règle aussi l’étouffement du son.
export const coupes = [
  0, 4, 8, 12, 16, 20, 24, 28, 32, 38, 44, 50, 58, 66, 74,
  84, 94, 104, 116, 130, 144, 160, 178, 196, 218, 240, 266, 292, 322, 354
]
export const cadence = 60
export const court = 422
export const signe = 504
const frequence = 48000
const pas = frequence / cadence
const tour = 2 * Math.PI

// Un accord pincé, rejoué avec un peu plus de corps à chaque frappe.
// Les partiels aigus et graves s’éteignent à des vitesses différentes.
export function composer() {
  const taille = signe * pas
  const pistes = [new Float64Array(taille), new Float64Array(taille)]
  let graine = 12389
  const hasard = () => (graine = graine * 16807 % 2147483647) / 2147483647 - .5
  for (const [k, debut] of coupes.entries()) {
    const dernier = debut === coupes.at(-1)
    const intervalle = ((coupes[k + 1] ?? 391) - debut) / cadence
    const corps = Math.min(1, (intervalle - .066) * 4.1)
    const duree = dernier ? .70 : Math.min(.38, intervalle * 1.18)
    const force = .66 + .26 * corps + (dernier ? .1 : .023 * hasard())
    const partiels = [
      // fréquence, intensité, demi-vie, glissement de hauteur, panoramique
      [349.23, .63, .027, .015, 0],
      [220, .22, .103, .008, -.09],
      [87.31, .11 + .05 * corps, .096, .055, 0],
      [439.82, .12, .077, .006, .21],
      [523.25, .192, .039, .017, .14],
      [261.63, .035, .063, .013, -.16],
      [1047.6, .033, .018, .020, .29],
      [1571.7, .049, .026, .021, -.29],
      [2282, .024, .012, .075, -.21]
    ]
    for (const [f, poids, vie, derive, cote] of partiels) {
      const phase = hasard() * .24
      const decay = vie * (.74 + .26 * corps) * (dernier ? 1.8 : 1)
      for (let i = 0; i < duree * frequence; i++) {
        const t = i / frequence
        const attaque = 1 - Math.exp(-t * (f < 250 ? 24 : f > 800 ? 1250 : 670))
        const extinction = Math.min(1,(duree - t) / Math.min(.045, duree * .48))
        const maintien = f < 250 ? (dernier ? .2 : .093) : f === 349.23 ? .035 + .04 * corps : 0
        const env = attaque * 2 ** (-Math.max(0,t-maintien) / decay) * extinction ** 2
        const angle = tour * f * (t + .009 * derive * (1 - Math.exp(-t / .009))) + phase
        const a = force * poids * env * Math.sin(angle)
        pistes[0][debut * pas + i] += a * (1 - cote)
        pistes[1][debut * pas + i] += a * (1 + cote)
      }
    }
  }

  // Deux petits déclics, un ressort et la butée du verrou.
  for (const [debut, f, force] of [[6.366, 1350, .35], [6.379, 812, .39], [6.386, 455, .21]]) {
    let filtre = 0
    for (let i = 0; i < .10 * frequence; i++) {
      const t = i / frequence
      filtre += .57 * (hasard() - filtre)
      const frappe = .62 * Math.sin(tour * f * t * (1 - 5 * t)) + 1.58 * filtre
      const a = force * Math.exp(-t * 118) * (1 - Math.exp(-t * 2100)) * frappe
      for (const piste of pistes) piste[Math.round(debut * frequence) + i] += a
    }
  }

  const stereo = new Int16Array(taille * 2)
  for (const [c, p] of pistes.entries()) {
    // Réflexions très courtes, décalées entre la gauche et la droite.
    for (let i = 0; i < taille; i++) {
      let v = p[i]
      for (const [retard, gain] of [[503 + 137*c,.066],[912 - 57*c,-.057],[1550+325*c,.037]]) {
        if (i >= retard) v += gain * p[i - retard]
      }
      stereo[2*i+c] = Math.round(27700 * Math.tanh(1.34 * v))
    }
  }
  return Buffer.from(stereo.buffer)
}
