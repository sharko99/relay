import type { GuideCatalogCopy } from './content';

/** French guide copy, keyed by guide id (structure lives in content.tsx).
 *  Full coverage is enforced by tests/localized.test.ts. */
export const GUIDE_COPY_FR: GuideCatalogCopy = {
  categories: {
    'getting-started': 'Premiers pas',
    requests: 'Requêtes',
    routines: 'Routines',
    data: 'Données et secrets',
    integrations: 'Intégrations',
    transfer: 'Import et export',
    preferences: 'Préférences',
  },
  guides: {
    welcome: {
      title: 'Bienvenue dans Relay',
      summary: 'Ce qu’est Relay et comment il s’organise.',
      pages: [
        {
          title: 'Un client API pensé pour le clavier',
          body: 'Relay envoie des requêtes HTTP, les enchaîne en routines et conserve le tout dans de simples fichiers qui vous appartiennent.\n\nVotre espace de travail est un dossier de YAML sur le disque. Modifiez-le ici, dans votre éditeur ou via git. Rien n’est enfermé dans une base de données.',
        },
        {
          title: 'Trouver ses repères',
          body: 'La barre latérale, à gauche, regroupe requêtes, dossiers et routines. La zone principale édite l’élément sélectionné.',
          points: [
            'Appuyez sur ⌘K pour la palette de commandes',
            'Appuyez sur ⌘, pour les réglages',
            'Cliquez droit sur un élément pour voir ses actions',
          ],
        },
        {
          title: 'Envoyer votre première requête',
          body: 'Créez une requête, saisissez une URL et appuyez sur ⌘Entrée. La réponse s’ouvre à côté avec statut, durée, en-têtes et corps formaté.',
        },
      ],
    },
    'command-palette': {
      title: 'La palette de commandes',
      summary: 'Lancer toute commande sans quitter le clavier.',
      pages: [
        {
          title: 'Un raccourci pour tout',
          body: 'Appuyez sur ⌘K pour ouvrir la palette, puis tapez pour filtrer chaque commande, requête et routine par nom.\n\nLa palette sert aussi à apprendre les raccourcis : chaque commande affiche sa touche en regard.',
        },
      ],
    },
    workspace: {
      title: 'Votre espace de travail',
      summary: 'Des fichiers sur le disque, portables et compatibles git.',
      pages: [
        {
          title: 'De simples fichiers à vous',
          body: 'Chaque requête, dossier et routine est un fichier sous la racine de votre espace de travail. Les noms suivent ce que vous tapez, l’arborescence reflète donc le dossier.',
        },
        {
          title: 'Modifier n’importe où',
          body: 'Ouvrez l’espace de travail dans votre éditeur ou versionnez-le avec git. Relay surveille les modifications externes et reste synchronisé.',
          points: [
            'Affichez tout élément dans le Finder depuis son menu contextuel',
            'Rechargez depuis le disque via le menu Fichier',
            'Les suppressions vont dans la corbeille du système et restent récupérables',
          ],
        },
      ],
    },
    'sending-requests': {
      title: 'Envoyer une requête',
      summary: 'Méthode, URL, envoi.',
      pages: [
        {
          title: 'Composer la requête',
          body: 'Choisissez une méthode, saisissez l’URL et envoyez avec ⌘Entrée. Collez une commande curl complète dans l’URL et Relay la décompose en méthode, en-têtes et corps.',
          points: ['Tapez « GET https://… » et la méthode se règle d’elle-même'],
        },
        {
          title: 'Lire la réponse',
          body: 'Statut, durée et taille figurent au-dessus du corps. Le corps est formaté, avec recherche intégrée ; en-têtes et cookies ont leurs propres onglets.',
        },
      ],
    },
    'params-headers-body': {
      title: 'En-têtes, paramètres et corps',
      summary: 'Façonner la requête avec des éditeurs clé/valeur.',
      pages: [
        {
          title: 'Éditeurs clé/valeur',
          body: 'Les paramètres de requête et les en-têtes sont de simples lignes à activer ou désactiver sans les supprimer. L’URL et l’éditeur de paramètres restent synchronisés pendant la saisie.',
        },
        {
          title: 'Corps de la requête',
          body: 'Choisissez JSON, formulaire ou brut. L’éditeur met le corps en évidence et signale les erreurs de syntaxe pendant la frappe.',
        },
      ],
    },
    authentication: {
      title: 'Authentification',
      summary: 'Auth bearer, basic et clé API.',
      pages: [
        {
          title: 'Configurer l’auth une fois',
          body: 'Ajoutez un jeton bearer, des identifiants basic ou une clé API depuis la section Auth. Référencez un secret de coffre pour que la valeur ne figure jamais dans le fichier de la requête.',
        },
      ],
    },
    references: {
      title: 'La grammaire {{reference}}',
      summary: 'Réutiliser des valeurs entre requêtes et étapes.',
      pages: [
        {
          title: 'Une grammaire, partout',
          body: 'Entourez un chemin de doubles accolades pour injecter une valeur à l’envoi, par exemple {{base_url}} ou {{login.json.token}}.\n\nLes références fonctionnent dans les URL, les en-têtes, les corps et l’auth.',
        },
        {
          title: 'D’où viennent les valeurs',
          body: 'Une référence se résout à partir de l’exécution en cours, des variables extraites, des entrées et de vos coffres.',
          points: [
            'Sortie d’étape : {{login.json.token}}',
            'Variable extraite : {{userId}}',
            'Secret de coffre : {{vault.stripe_key}}',
            '⌘-cliquez une référence pour voir sa valeur résolue',
          ],
        },
      ],
    },
    responses: {
      title: 'Lire les réponses',
      summary: 'Inspecter statut, corps, en-têtes et cookies.',
      pages: [
        {
          title: 'Tout sur la réponse',
          body: 'Le panneau de réponse affiche le statut et la durée, un corps formaté avec recherche, ainsi que les en-têtes et cookies de la réponse.',
          points: [
            'Cliquez une valeur pour la copier',
            'Recherchez dans le corps via la barre de recherche',
          ],
        },
      ],
    },
    cookies: {
      title: 'Cookies',
      summary: 'Inspecter les cookies de la session.',
      pages: [
        {
          title: 'Les cookies de session',
          body: 'Les réponses qui définissent des cookies alimentent une réserve de session, groupée par domaine. Elle vit en mémoire et se vide à la fermeture de l’app.\n\nOuvrez-la depuis le menu Outils pour inspecter ou supprimer un cookie.',
        },
      ],
    },
    'routines-intro': {
      title: 'Ce que sont les routines',
      summary: 'Enchaîner des requêtes en un flux répétable.',
      pages: [
        {
          title: 'Des requêtes, dans l’ordre',
          body: 'Une routine exécute une séquence d’étapes sur un canevas : envoyer des requêtes, passer des valeurs de l’une à l’autre, brancher sur des conditions et marquer une pause pour une saisie au besoin.',
        },
        {
          title: 'Construire sur le canevas',
          body: 'Ajoutez des étapes, reliez-les et appuyez sur Exécuter. Une bande de progression suit chaque étape en direct, et échap arrête l’exécution à tout moment.',
        },
      ],
    },
    'routine-steps': {
      title: 'Étapes et dépendances',
      summary: 'Passer des valeurs d’une étape à la suivante.',
      pages: [
        {
          title: 'Extraire et réutiliser',
          body: 'Une étape peut extraire une valeur de sa réponse dans une variable, qu’une étape ultérieure référence ensuite avec {{name}}. Relay suit les dépendances entre étapes.',
          points: ['Les dépendances manquantes sont signalées avant l’exécution'],
        },
      ],
    },
    'routine-conditions': {
      title: 'Conditions et étapes interactives',
      summary: 'Brancher sur les résultats et attendre une saisie.',
      pages: [
        {
          title: 'Décider en cours de route',
          body: 'Une étape Si oriente l’exécution selon une valeur d’une réponse précédente. Une étape Sélection ou Demander marque une pause pour capturer un choix ou une saisie avant de continuer.',
        },
      ],
    },
    'running-routines': {
      title: 'Exécuter une routine',
      summary: 'Exécuter, suivre et relancer des étapes seules.',
      pages: [
        {
          title: 'Exécuter et suivre',
          body: 'Appuyez sur Exécuter pour lancer toute la routine, ou exécutez une seule étape pour la tester isolément. La bande de progression affiche chaque résultat, et échap arrête l’exécution.',
        },
      ],
    },
    vaults: {
      title: 'Environnements et coffres',
      summary: 'Changer de valeurs selon l’environnement.',
      pages: [
        {
          title: 'Des jeux de valeurs nommés',
          body: 'Un coffre est un jeu nommé de clés, comme base_url ou api_key. Référencez-les partout avec {{key}} et changez de coffre pour pointer les mêmes requêtes vers dev, staging ou production.',
        },
        {
          title: 'Valeurs en clair ou secrets',
          body: 'Une valeur est en clair par défaut. Passez-la en secret et elle rejoint le trousseau du système, hors des fichiers de l’espace de travail.',
        },
      ],
    },
    secrets: {
      title: 'Secrets et trousseau',
      summary: 'Comment Relay garde les secrets hors des fichiers.',
      pages: [
        {
          title: 'Les secrets restent dans le trousseau',
          body: 'Un secret ne touche jamais le YAML de l’espace de travail. Il se résout à l’envoi, s’affiche en puces dans les rapports et apparaît comme « secret » dans l’aperçu d’une référence.',
          points: ['Révélez une valeur à la demande depuis sa carte d’aperçu'],
        },
      ],
    },
    'webhook-listener': {
      title: 'Écouteur de webhooks',
      summary: 'Capter de vrais webhooks sur une URL générée.',
      pages: [
        {
          title: 'Une URL publique pour votre espace de travail',
          body: 'Relay génère une URL de canal à transmettre à n’importe quel service. Démarrez l’écoute et chaque requête reçue arrive dans la boîte de réception.',
        },
        {
          title: 'Inspecter et réutiliser',
          body: 'Sélectionnez une capture pour voir sa méthode, ses en-têtes et son corps. Enregistrez-en une comme requête pour la rejouer ou la retravailler.',
          points: [
            'Régénérez l’URL en cas de fuite',
            'La boîte de réception persiste avec l’espace de travail',
          ],
        },
      ],
    },
    mcp: {
      title: 'Serveurs MCP',
      summary: 'Exposer votre espace de travail aux agents IA.',
      pages: [
        {
          title: 'Vos requêtes comme outils',
          body: 'Relay exécute un serveur Model Context Protocol pour qu’un agent IA liste et envoie les requêtes de votre espace de travail comme outils, avec vos coffres et votre environnement.',
        },
        {
          title: 'Gérer les serveurs',
          body: 'Ajoutez et configurez des serveurs depuis le gestionnaire MCP. Chacun est limité à ce que vous exposez, rien de plus.',
        },
      ],
    },
    importing: {
      title: 'Importer des collections',
      summary: 'Récupérer Postman, OpenAPI ou Bruno.',
      pages: [
        {
          title: 'Partir de l’existant',
          body: 'Importez une collection Postman, une spécification OpenAPI ou une collection Bruno depuis le menu Fichier. Relay la convertit en requêtes et dossiers de l’espace de travail sur le disque.',
        },
      ],
    },
    exporting: {
      title: 'Exporter',
      summary: 'Transmettre en code, Postman ou .env.',
      pages: [
        {
          title: 'Emporter ailleurs',
          body: 'Exportez une requête ou une routine en code dans votre langage, une collection Postman, ou un coffre en fichier .env. Le tout depuis le menu Fichier.',
        },
      ],
    },
    network: {
      title: 'Réseau',
      summary: 'Proxy, DNS, certificats client et CA de confiance.',
      pages: [
        {
          title: 'Atteindre les API où qu’elles soient',
          body: 'L’onglet Réseau configure un proxy HTTP, un serveur DNS personnalisé, des certificats client pour le mTLS et des certificats CA de confiance supplémentaires. Ces réglages sont propres à la machine, hors de l’espace de travail partagé.',
        },
      ],
    },
    'shortcuts-theme': {
      title: 'Raccourcis et thème',
      summary: 'Apprendre les touches et choisir un style.',
      pages: [
        {
          title: 'Régler l’essentiel',
          body: 'L’onglet Raccourcis liste toutes les touches. L’onglet Général bascule entre clair et sombre. La palette de commandes enseigne les raccourcis au fil de l’usage.',
        },
      ],
    },
  },
};
