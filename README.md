# CallKacem

Application web de covoiturage local pour membres d’un même établissement.

## Démarrage

Prérequis Node.js 22.13 ou ultérieur.

```powershell
npm start
```

Ouvrir http://127.0.0.1:3000. Le serveur sert l’interface et l’API. Aucun paquet npm externe n’est nécessaire. SQLite est créé dans `data/callkacem.sqlite` au démarrage. Le port est configurable avec la variable PORT.

## Parcours

Créer deux comptes avec le même nom d’établissement. Avec le premier, publier un trajet futur. Se déconnecter, créer le second compte, rechercher puis réserver une place. L’historique présente les trajets et réservations. Un avis devient disponible après la date de départ.

## Structure

- `frontend/` contient les pages et composants de l’interface JavaScript, HTML et CSS.
- `backend/server.js` expose les routes JSON et les règles métier.
- `docs/` contient le cahier des charges, la charte de projet, la charte graphique, le guide utilisateur en HTML et le prompt Figma.

## Limites

Version locale destinée à la formation. Les sessions sont conservées en mémoire et prennent fin au redémarrage. La date de départ sert de seuil pour laisser un avis. Le paiement, la messagerie, l’annulation et la cartographie ne sont pas inclus. Aucun prototype Figma n’a été créé dans un compte externe. Le prompt fourni décrit les écrans à reproduire.

## Rôles et validation
Choisir Passager, Conducteur ou Administrateur à l’inscription. Pour créer un administrateur, définir $env:CALLKACEM_ADMIN_CODE="mon-code-administrateur" avant npm.cmd start. Les anciens comptes restent passagers. Les trajets soumis attendent la décision de l’administration du même établissement. Voir docs/Espaces_et_validation.html.
