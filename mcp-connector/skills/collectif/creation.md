# Création d'un collectif — accompagnement (v1.3)

> Livré avec l'amorce `collectif` (v2.2), à côté de `SKILL.md`, et jamais lu
> sur un pod : aucun pod ne le porte avant que le collectif existe.
> Depuis la v1 : le brouillon est en `sc:` ; la moitié adhésion n'a plus
> besoin d'agent, la moitié pipeline le déclare avec `sc:feature sc:Sharing`.
> Depuis la v1.1 (pratique OpenFab et Syntonie, 2026-11-28) : les questions
> avant le brouillon ; chaque fichier se crée et se colle, jamais un gabarit
> à téléverser ; `members.ttl` ; les règles propres du roster se vérifient ;
> l'agent commun se choisit avant le premier partage ; le profil se lit avec
> son profil étendu.
> Depuis la v1.3 (pratique mom-team, 2026-12-03) : l'agent commun est
> conseillé **avant** `config.ttl` ; s'il existe, le brouillon déclare le
> partage d'emblée, et le fichier ne se remplace pas ensuite.

Pour l'agent qui accompagne la personne qui crée un collectif. Il
diagnostique l'état du pod et ne propose **qu'une étape suivante**, comme
`onboarding.md` pour un nouveau venu. Les invariants de `SKILL.md` valent
ici. **Tu n'écris rien sur le pod du collectif** pendant la création : ni
`config.ttl`, ni règle (`.acl`), ni dossier, ni fichier. La mise en place
demande Control, et `config.ttl` ne doit jamais être modifiable par l'agent
qu'il nomme. La personne fait chaque étape dans le backoffice, connectée
avec le compte du collectif ; toi, tu rédiges le brouillon de `config.ttl`
et tu vérifies ensuite, en lecture seule. Les libellés du backoffice sont
cités tels qu'il les affiche, en anglais.

Demande d'abord, ensemble et sans les deviner : l'adresse du pod du
collectif, telle que le backoffice ou le serveur la donne (dossier ou
sous-domaine : n'en déduis rien), et le WebID du compte du collectif
(affiché sur You). Les instructions du projet les donnent souvent : lis-les
avant de demander.

**Le profil du compte**, ici, c'est sa carte **et** son profil étendu : les
documents qu'elle lie par `rdfs:seeAlso` ou `foaf:isPrimaryTopicOf`, un
niveau, seulement à l'intérieur d'un `pim:storage` qu'elle déclare. Un
WebID sur le domaine du collectif (`https://id.openfab.be/profile/card#me`)
est une carte qu'aucune app ne peut écrire : `ldp:inbox`, `acl:delegates`
et `org:memberOf` sont alors dans `profile/about.ttl` du pod (ADR 002 de
solid-kit, amendement du 2026-11-26).

**Avant le brouillon, pose les questions**, toutes à la fois, une seule
fois : le fichier s'écrit une fois, complet pour son étape. Corriger un
fichier juste après l'avoir fait poser abîme la confiance d'une personne
qui découvre le système.

1. **Le nom court** (`#openfab`) : définitif, chaque membre l'écrit dans son
   `org:memberOf`. Un mot, sans espace.
2. **Le nom affiché** (`foaf:name`).
3. **Le titre et le paragraphe d'accueil** (`schema:slogan`,
   `schema:description`) : ce que lit une personne invitée.
4. **Avec un agent commun (conseillé), ou adhésion seule.** Pas requis,
   mais la plupart des fonctions du collectif passeront par lui (tirer,
   confronter, rapports), et en changer après le premier partage oblige
   chaque membre à repartager. S'il existe déjà, le brouillon déclare le
   partage dès le départ (moitié pipeline, plus bas).

Si le contexte (instructions du projet, FAQ, réponses déjà faites) donne
déjà une réponse, propose-la et demande de la confirmer ; ne la présente
pas comme acquise.

**Dis peu, au bon moment.** Tu gardes la vue d'ensemble ; tu ne donnes que
ce qui sert l'étape en cours. Pas de cas futurs, pas de commentaires longs
dans les fichiers. Quand le collectif a un `guide/` (FAQ, glossaire) ou des
README, c'est là que tu puises les explications.
`config.ttl` est à la racine de ce pod. Un espace créé par une app guidée
peut déjà avoir la moitié adhésion : la table commence alors à la moitié
pipeline. Un `config.ttl` déjà là en `hs:` (HyperScope, Maps of Making) se
lit pareil et on ne le réécrit pas : c'est son propriétaire qui le migre, s'il le veut.

## Constater sans écrire

- **Une liste de la racine**, un niveau : souvent lisible par tous
  (réglage par défaut de Community Solid Server), elle dit ce qui existe.
  C'est la seule liste hors de ce que `config.ttl` nomme.
- **401/403 ne veut pas dire absent** : un serveur refuse aussi un fichier
  qui n'existe pas à qui ne peut pas le lire. Absent de la liste de la
  racine : il n'existe pas. Présent et refusé : il existe et ne t'est pas
  ouvert. Ce qui ne se voit pas de dehors (une règle héritée, une liste
  refusée), la personne le lit dans Pods → l'élément → `···` → Who can
  access it.

## État et étape suivante

Lis chaque moitié dans l'ordre : la première ligne vraie donne la seule
étape à proposer. Après chaque étape, vérifie (dernière section).

### Moitié adhésion : assez pour inviter et accepter

| État constaté | Comment tu le constates | Étape suivante proposée |
|---|---|---|
| Pas de compte pour le collectif | la personne n'a pas d'adresse de pod à donner | Créer le compte chez le fournisseur, comme celui d'une personne, puis se connecter au backoffice avec lui. Le nom est définitif : il est dans l'IRI du collectif et dans le `org:memberOf` de chaque membre |
| Compte, pas d'inbox | le profil du compte (carte et profil étendu) n'a pas de `ldp:inbox` | You → « Create my inbox » |
| Pas encore d'agent commun (conseillé, sauf adhésion seule choisie) | le profil du compte ne déclare aucun `acl:delegates`, et la personne n'a pas d'adresse d'agent à donner | **Avant `config.ttl`** : You → New agent (un nom qui dit son rôle), puis You → « May act for you » → Add. Le brouillon le déclarera d'emblée (première ligne de la moitié pipeline). Si la personne choisit l'adhésion seule, passe |
| Pas de `config.ttl` | absent de la liste de la racine, ou 404 | Les questions (plus haut), puis le brouillon (plus bas), montré en entier ; la personne fait Pods → New file `config.ttl` à la racine, et colle le brouillon |
| `config.ttl` refusé | présent dans la liste, 401/403 en lecture | Pods → `config.ttl` → `···` → Who can access it → Anyone with the link → Save |
| `config.ttl` invalide | ne se lit pas comme du Turtle, ou une propriété requise manque ou se répète | Le brouillon corrigé, montré en entier ; la personne remplace le fichier et le garde public |
| Pas de roster | le document que `sc:roster` nomme est absent de la liste de la racine | Pods → New file `members.ttl` à la racine, avec une seule ligne : `@prefix foaf: <http://xmlns.com/foaf/0.1/> .` Vide, il est complet : accepter y ajoute chaque membre. (`members.ttl` est le nom par défaut ; un collectif plus ancien a `membres.ttl` : c'est `sc:roster` qui fait foi.) |
| Roster trop ouvert | tu le lis (200) sans être ni membre ni `sc:agent` (s'il y en a un) | Pods → le roster → `···` → Who can access it → Only me → Save |
| Roster sans règles à lui | **tu ne peux pas le voir** (un `.acl` ne t'est pas lisible) : demande à la personne. « Only me » affiché ne prouve rien : hérité et propre se ressemblent. La preuve : sous Technical rules, le nom affiché est `members.ttl.acl` | Who can access it → Only me → Save, même si rien ne semble changer : accepter une demande est refusé tant qu'il hérite |
| Un copropriétaire manque au roster | « Only me » ne garde que le compte connecté : un autre propriétaire du pod (le collectif parent, par exemple) disparaît des règles | Who can access it → Named people → ajouter son WebID → Can edit (il émet ou suit les adhésions), ou Can read → Save. Les règles attendues : le compte (Control), chaque copropriétaire, personne d'autre, pas de lecture publique |

### Moitié pipeline : facultative, pour un agent qui tire et confronte

Elle s'active en la déclarant : `sc:feature sc:Sharing` et `sc:agent` dans
`config.ttl`. Sans elle, le collectif reste d'adhésion seule, et c'est
complet. Quand l'agent commun existe et agit pour le compte avant le
brouillon (conseillé), les lignes « pipeline » entrent dans le premier
`config.ttl` : ses deux premières lignes sont alors déjà vraies.

| État constaté | Comment tu le constates | Étape suivante proposée |
|---|---|---|
| Pas d'agent commun | `config.ttl` ne nomme pas de `sc:agent`, ou le document qu'il nomme ne se lit pas | **Choisis-le avant le premier partage** : chaque membre qui partage lui donne la lecture, et en changer oblige chacun à repartager. Il est distinct de l'agent « opérateur » de la personne qui coordonne (souvent toi) : deux rôles, deux WebID, chacun s'arrête seul. You → New agent (un nom qui dit son rôle, `intern-agent` chez OpenFab). « Connect to AI » attend qu'il ait du travail. You affiche son adresse : `profile/<nom>#me` dans le pod du collectif |
| L'agent n'agit pas pour le collectif | le profil du compte (carte et profil étendu) ne déclare pas `acl:delegates` pour l'agent que You affiche | You → « May act for you » → Add (l'agent y est proposé). Créer l'agent ne le fait pas |
| Le partage n'est pas déclaré, ou nomme un autre agent | `config.ttl` sans `sc:feature sc:Sharing` ou sans `sc:agent` ; ou l'adresse que You affiche (la personne te la donne) diffère de `sc:agent` ; ou tu dois être l'agent commun et ton `webId` diffère | Le brouillon complété avec l'adresse de You (lignes « pipeline », plus bas) ; la personne remplace `config.ttl` et le garde public. Un collectif qui déclare `sc:Sharing` sans exactement un `sc:agent` est refusé par le connecteur |
| L'agent ne lit pas l'inbox | tu es l'agent commun et la liste de `ldp:inbox` est refusée | Lecture pour `sc:agent` sur `inbox/`, avec `acl:default` pour les messages : Pods → `inbox/` → `···` → Who can access it → Technical rules → Edit these rules (sur ordinateur) : ajouter le bloc `#agentRead` (plus bas). Lecture seulement |
| L'agent ne lit pas le roster | tu es l'agent commun et `sc:roster` est refusé | Pods → le roster → `···` → Who can access it → Named people → Add a person by their WebID : `sc:agent`, Can read → Save |
| Pas de procédures | `sc:procedures` absent de `config.ttl`, ou `principles/` absent de la liste de la racine | Créer `principles/`, y créer à plat les trois `procedure-*.md` (New file, puis coller le texte de `mcp-connector/procedures/` du connecteur, que tu donnes en entier), puis les principes du collectif à côté ; `sc:procedures <principles/>` ajouté au `config.ttl` **une fois le dossier fait**, pas avant |
| Pas de guide public | `sc:guide` absent de `config.ttl`, ou sa liste refusée | Créer `guide/`, puis y créer `onboarding.md`, `faq.md`, `glossaire.md` (New file, puis coller le texte de `templates/collective/guide/` du backoffice, que tu donnes en entier) ; Who can access it → Anyone with the link → Save, sur le dossier entier ; `sc:guide <guide/>` ajouté au `config.ttl` une fois le dossier fait |
| Un dossier partagé hérite encore | la personne voit « Inherit from parent » sur `principles/`, `chantiers/`, `briefs/`, puis `depots/` et `confrontations/` quand l'agent les a créés | Who can access it → Named people → ajouter `sc:agent` (Can edit là où ses procédures écrivent : `depots/`, `confrontations/`, `chantiers/` ; Can read ailleurs) → Save. Accepter un membre est refusé tant qu'un de ces dossiers hérite |

### Prêt à inviter

La moitié adhésion suffit pour inviter : le collectif apparaît dans
Collectives, et accepter une demande fonctionne (le membre reçoit la lecture
du roster, rien d'autre ; **chaque agent que son profil déclare la reçoit
aussi**, sans choix : dis-le avant le premier accept) ; avec la moitié pipeline, l'agent commun tire et
confronte dès qu'un membre partage. Puis, dans l'ordre :

1. **L'adresse d'invitation** : la personne la copie dans Collectives → le
   collectif → « Invitation link ». Tu ne la composes pas.
2. **Facultatif** : elle l'ajoute à `config.ttl` en `schema:url` (le
   brouillon, avec ce qu'elle a copié ; fichier remplacé, gardé public),
   pour qu'un agent puisse la donner.
3. **Ensuite**, chaque nouveau venu suit `onboarding.md` (`sc:guide`) :
   l'accueil de `SKILL.md`, puis l'agent du membre.

## Le brouillon de `config.ttl`

Tu le remplis avec les réponses aux questions (plus haut), tu le montres en
entier, elle le colle dans un nouveau fichier. Pas de commentaire dans le
fichier : ce qu'il faut savoir, tu le dis à côté. Un document neuf s'écrit
en `sc:` (`https://w3id.org/solid-collective/vocab#`) ; on n'écrit plus
`hs:`. Il ne nomme que ce qui existe : un dossier, un agent ou une adresse
qui n'existe pas encore attend son étape.

**Moitié adhésion**, sans agent :

```turtle
@prefix sc:     <https://w3id.org/solid-collective/vocab#> .
@prefix foaf:   <http://xmlns.com/foaf/0.1/> .
@prefix ldp:    <http://www.w3.org/ns/ldp#> .
@prefix schema: <http://schema.org/> .

<#NOM> a sc:Collective, foaf:Group ;
    foaf:name "NOM-DU-COLLECTIF" ;
    sc:roster <members.ttl> ;
    ldp:inbox <inbox/> ;
    schema:slogan "TITRE-POUR-LES-NOUVEAUX-VENUS" ;
    schema:description "UN-PARAGRAPHE-SUR-CE-QUE-SIGNIFIE-ADHERER" .
```

**Moitié pipeline**, à insérer dans le sujet, avant `schema:slogan`, en
deux temps. D'abord le partage, quand l'agent commun existe et agit pour le
collectif ; le fichier entier est remplacé, et reste public :

```turtle
    sc:feature sc:Sharing ;
    sc:agent <profile/AGENT#me> ;
    sc:suggestedFolder "shared/NOM/" ;
```

Puis, chacune une fois son dossier fait (table plus haut) :

```turtle
    sc:procedures <principles/> ;
    sc:guide <guide/> ;
```

**La lecture de l'agent commun sur `inbox/`**, le bloc que la personne
ajoute dans Edit these rules, sans toucher aux autres (AGENT-WEBID : l'adresse
complète que You affiche) :

```turtle
<#agentRead>
    a acl:Authorization;
    acl:agent <AGENT-WEBID>;
    acl:accessTo <./>;
    acl:default <./>;
    acl:mode acl:Read.
```

- **`<#NOM>`** est l'IRI du collectif, et celle de son groupe : chaque
  membre l'écrit dans son `org:memberOf` (`…/config.ttl#NOM`). Elle ne
  change plus : NOM se choisit une fois, un mot court sans espace.
- **Pas d'agent dans la moitié adhésion** : un collectif sans
  `sc:feature sc:Sharing` n'en a pas besoin, et n'en nomme pas. Ne devine
  aucune adresse d'agent avant qu'il existe.
- **`sc:feature sc:Sharing` et `sc:agent`** vont ensemble : le partage
  demande exactement un `sc:agent`, et le connecteur refuse l'un sans
  l'autre (ADR 006 §7). `sc:agent` est l'adresse que You affiche une
  fois l'agent créé (`profile/AGENT#me`), jamais une adresse supposée : un
  membre qui partage lui donne la lecture.
- **`sc:suggestedFolder`** : le dossier que le collectif suggère, relatif au
  pod de chaque membre, avec `/` final. Facultatif ; chacun choisit le sien.
- **`sc:procedures`, `sc:guide`** : avec la moitié pipeline seulement, et
  seulement une fois leur dossier fait.
  **`schema:slogan`, `schema:description`** : les mots de l'écran
  d'invitation. **`schema:url`** : copiée du backoffice une fois le
  collectif visible (« Prêt à inviter »). Le titre et la description, tu les
  as demandés avant : pas de ligne laissée pour plus tard.

## Vérifier de l'extérieur

Lecture seule. Chaque résultat est un statut à rapporter, pas un obstacle à
contourner.

| Ce que tu lis | Attendu | Sinon |
|---|---|---|
| `config.ttl` | 200, du Turtle, un seul sujet `a sc:Collective` (ou `a hs:Collective`, s'il est ancien) ; `foaf:name`, `sc:roster`, `ldp:inbox` exactement une fois ; `sc:agent` exactement une fois avec `sc:feature sc:Sharing`, au plus une fois sans ; `sc:suggestedFolder`, `schema:url`, `sc:procedures`, `sc:guide` au plus une fois ; aucune propriété donnée à la fois en `sc:` et en `hs:` | nomme ce qui manque, se répète ou se contredit ; brouillon corrigé |
| `config.ttl`, sans compte | la personne l'ouvre dans une fenêtre privée : il s'affiche | pas public : ton 200 peut venir d'un droit qu'on t'a donné |
| `ldp:inbox` | le même dans `config.ttl` et dans le profil du compte (carte et profil étendu) | l'un des deux pointe ailleurs |
| `sc:roster` | refusé (401/403) si tu n'es ni membre ni `sc:agent` : c'est la bonne réponse ; 200 si tu es `sc:agent`, moitié pipeline faite | trop ouvert, ou l'agent sans lecture |
| le document de `sc:agent` (moitié pipeline seulement) | 200 | l'agent n'existe pas, ou `sc:agent` ne le nomme pas |
| `solid_whoami`, si tu dois être l'agent commun | `webId` égal à `sc:agent`, au caractère près | ce connecteur n'est pas l'agent nommé |
| le profil du compte (carte et profil étendu), même cas | `acl:delegates` vers `sc:agent` | « May act for you » reste à faire |
| la liste de `sc:procedures` | les trois `procedure-*.md`, listés directement, pas dans un sous-dossier ; refusée si tu n'es ni membre ni agent | une procédure ailleurs n'en est pas une (`SKILL.md`, étape 6) |
| la liste de `sc:guide`, puis `onboarding.md` | lisibles sans être membre | le guide n'est pas public |

Ne teste jamais l'inbox en y postant : un message de test serait lu comme
une demande. Ne parcours pas le pod : la racine, puis ce que `config.ttl`
nomme.
