# HERE 5-kamp

Poäng och ställning för 5-kampen på Liseberg. Appen är vanlig HTML, CSS och JavaScript utan byggsteg och fungerar på mobilen direkt i webbläsaren.

## Var datan ligger

All data sparas som JSON-filer i branchen [`data`](https://github.com/niklas-here/5-kamp/tree/data) i det här repot:

- `games.json` har grenarna och hur många grenar 5-kampen ska ha totalt.
- `players/<id>.json` är en fil per spelare med namn, figur, färg och resultat per gren.

Varje ändring i appen blir en commit, så historiken visar vem som fick vad och när. Appens kod ligger på `main`, och därför krockar inte nya resultat med kodändringar.

## Nyckeln

En webbsida kan inte skriva till GitHub på egen hand. Appen går via GitHub API och behöver en nyckel (fine-grained personal access token) för att läsa och skriva.

1. Öppna https://github.com/settings/personal-access-tokens/new
2. Sätt utgångsdatum till några dagar efter eventet.
3. Under Repository access, välj Only select repositories och sedan `5-kamp`.
4. Under Permissions, sätt Contents till Read and write.
5. Skapa nyckeln och kopiera den.

Öppna appen, klistra in nyckeln och gå till Inställningar. Där finns knappen Dela inbjudningslänk. Länken ser ut som `https://<appens adress>/#k=<nyckeln>` och kopplar in den som öppnar den direkt.

Alla med länken kan ändra i repot. Dela den bara med de som är med och låt nyckeln gå ut efter eventet.

## Poängen

I varje gren får 1:an lika många poäng som det finns spelare, 2:an en poäng mindre och så vidare. Delad placering ger samma poäng och den som inte spelat en gren får 0 där. Flest poäng totalt vinner, och vid lika vinner den med flest grensegrar.

Placeringar är tillfälliga tills alla har spelat grenen. Vinstchansen räknas fram genom att appen spelar klart turneringen 4 000 gånger med slumpade resultat för det som saknas, där den som gått bra hittills får något bättre odds. Planerade grenar som inte är skapade än räknas med.

## Köra lokalt

```bash
python3 -m http.server 5173
```

Öppna http://localhost:5173 och välj demoläget om du vill testa utan nyckel. Demoläget sparar bara i webbläsaren.

Tester:

```bash
node --test tests/scoring.test.mjs
```

`tests/github-store.test.mjs` kör mot riktiga GitHub och behöver `GH_TOKEN` och en tillfällig branch i `TEST_BRANCH`.
