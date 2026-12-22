const { SignJWT, importPKCS8 } = require('jose');

// La clave de Google no va en el código: pasá la ruta del JSON (guardado fuera del proyecto) en
// GOOGLE_SERVICE_ACCOUNT_FILE
const SERVICE_ACCOUNT = JSON.parse(require('fs').readFileSync(process.env.GOOGLE_SERVICE_ACCOUNT_FILE, 'utf8'));

async function getGoogleToken() {
  const alg = 'RS256';
  const privateKey = await importPKCS8(SERVICE_ACCOUNT.private_key, alg);
  const jwt = await new SignJWT({
    iss: SERVICE_ACCOUNT.client_email,
    scope: "https://www.googleapis.com/auth/drive.readonly",
    aud: "https://oauth2.googleapis.com/token"
  })
    .setProtectedHeader({ alg })
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(privateKey);

  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: jwt
    })
  });
  const data = await res.json();
  return data.access_token;
}

async function listFolders() {
  const token = await getGoogleToken();
  // Folder ID for Colecta (I need to find it first, or just list root children)
  const rootId = '14Lga1RTr9xz8xEjwaFlxdLl_06oKUlVL';
  
  const res = await fetch(`https://www.googleapis.com/drive/v3/files?q='${rootId}'+in+parents+and+mimeType='application/vnd.google-apps.folder'&fields=files(id,name)`, {
    headers: { 'Authorization': `Bearer ${token}` }
  });
  const cats = await res.json();
  console.log("Categories:", cats.files.map(f => f.name));

  const colecta = cats.files.find(f => f.name.toLowerCase() === 'colecta');
  if (colecta) {
    const res2 = await fetch(`https://www.googleapis.com/drive/v3/files?q='${colecta.id}'+in+parents+and+mimeType='application/vnd.google-apps.folder'&fields=files(id,name)`, {
      headers: { 'Authorization': `Bearer ${token}` }
    });
    const folders = await res2.json();
    console.log("Colecta Folders:", folders.files.map(f => f.name));
  }
}

listFolders();
