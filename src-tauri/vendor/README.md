# Adaptation des extensions Tauri à zbus 6

Les versions publiées de ces deux extensions dépendent de zbus 5 sous Linux.
Pour appliquer RUSTSEC-2026-0724, Clave utilise ici les sources de bureau
des archives crates.io déjà verrouillées, avec les licences MIT et Apache 2.0.
Les sommes SHA-256 des archives ont été vérifiées avant extraction.

| Archive | SHA-256 d’origine |
|---|---|
| tauri-plugin-opener 2.5.5 | `60d60366174b745b4ef5824b8bbc1c457fd08f0ce101ff643c0a49181a9f4e91` |
| tauri-plugin-single-instance 2.4.5 | `db817fe9295e19b7d8357e900af31edb93703dd9fb6de524b007b47b6afc63b0` |

Les manifestes ciblent zbus 6.9 et zruntime. Les appels D-Bus de
`reveal_item_in_dir.rs` et de `platform_impl/linux.rs` utilisent leur API
asynchrone. Les implémentations Windows et macOS et les contrôles d’accès
aux URL sont ceux des archives. Le script de compilation de l’extension
opener génère ses schémas et permissions à partir des commandes d’origine.

Quand les deux extensions publiées accepteront une version corrigée de zbus,
revenir aux dépendances du registre et vérifier le graphe Linux avec
`cargo tree --target x86_64-unknown-linux-gnu -i zbus`, puis relancer
l’audit et les trois suites de compilation.
