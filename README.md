# Sprungwerk im Browser bereitstellen

1. Lade den Inhalt dieses Ordners in ein privates GitHub-Repository. Die Dateien `render.yaml` und `server.cjs` gehören ins Hauptverzeichnis.
2. Erstelle in Render über **New → Blueprint** einen Dienst aus diesem Repository. Wenn Render nach Umgebungsvariablen fragt, trage die Project URL als `NEXT_PUBLIC_SUPABASE_URL` und den Publishable Key als `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` ein.
3. Render vergibt eine HTTPS-Adresse mit der Endung `.onrender.com`. Setze in Supabase unter **Authentication → URL Configuration** die **Site URL** auf diese Adresse. Füge bei **Redirect URLs** dieselbe Adresse mit `/?account=1` am Ende hinzu.
4. Richte für Anmeldelinks an externe Spieler einen eigenen SMTP-Dienst in Supabase ein. Supabase beschränkt den Standard-Mailversand auf Adressen des Projektteams. https://supabase.com/docs/guides/auth/auth-smtp
5. Öffne die Render-Adresse in zwei Browsern. Erstelle in einem Browser einen Versus-Raum und teste im anderen den Beitrittslink. Prüfe danach die E-Mail-Anmeldung mit zwei erlaubten Adressen.

Der kostenlose Render-Dienst kann bei Inaktivität einschlafen. Laufende Versus-Räume liegen im Arbeitsspeicher und gehen beim Neustart des Servers verloren. Anzeigenamen speichert Supabase im Konto. Quick Pairing verwendet einen gemeinsamen mittleren Parkour mit Zughinweisen. Ratings und öffentliche Ranglisten sind für einen späteren Schritt vorgesehen.
