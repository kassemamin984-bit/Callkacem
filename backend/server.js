import http from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
mkdirSync(path.join(root, 'data'), {recursive:true});
const db = new DatabaseSync(path.join(root, 'data', 'callkacem.sqlite'));
db.exec(`PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, name TEXT NOT NULL, email TEXT NOT NULL UNIQUE, school TEXT NOT NULL, password TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS trips(id INTEGER PRIMARY KEY, driver INTEGER NOT NULL REFERENCES users(id), origin TEXT NOT NULL, destination TEXT NOT NULL, departure TEXT NOT NULL, seats INTEGER NOT NULL CHECK(seats>0), status TEXT NOT NULL DEFAULT 'open');
CREATE TABLE IF NOT EXISTS bookings(id INTEGER PRIMARY KEY, trip INTEGER NOT NULL REFERENCES trips(id), passenger INTEGER NOT NULL REFERENCES users(id), seats INTEGER NOT NULL CHECK(seats>0), status TEXT NOT NULL DEFAULT 'confirmed', UNIQUE(trip,passenger));
CREATE TABLE IF NOT EXISTS reviews(id INTEGER PRIMARY KEY, booking INTEGER NOT NULL UNIQUE REFERENCES bookings(id), rating INTEGER NOT NULL CHECK(rating BETWEEN 1 AND 5), comment TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS trip_search ON trips(departure,origin,destination);
`);
if(!db.prepare('PRAGMA table_info(users)').all().some(c=>c.name==='role')) {
  db.exec("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'passenger'");
}
const sessions = new Map();
const fail = (status,message) => {throw Object.assign(new Error(message),{status});};
const clean = value => String(value ?? '').trim();
const publicUser = u => ({id:u.id,name:u.name,email:u.email,school:u.school,role:u.role});
function passwordHash(password) {
  const salt=randomBytes(16).toString('hex');
  return salt+':'+scryptSync(password,salt,64).toString('hex');
}
function matches(password,stored) {
  const [salt,hash]=stored.split(':');
  return timingSafeEqual(scryptSync(password,salt,64),Buffer.from(hash,'hex'));
}
function current(req) {
  const token=(req.headers.cookie||'').split('; ').find(x=>x.startsWith('ck_session='))?.slice(11);
  return db.prepare('SELECT * FROM users WHERE id=?').get(sessions.get(token)??-1);
}
function session(res,user) {
  const token=randomBytes(32).toString('hex');
  sessions.set(token,user.id);
  res.setHeader('Set-Cookie','ck_session='+token+'; HttpOnly; SameSite=Lax; Path=/');
}
function requireUser(req) {return current(req)||fail(401,'Connectez-vous pour continuer.');}
async function body(req) {
  let data=''; for await (const chunk of req) {data+=chunk;if(data.length>20000)fail(413,'Requête trop longue.');}
  try {return JSON.parse(data||'{}');} catch {fail(400,'Données JSON invalides.');}
}
const tripQuery = `SELECT t.*,u.name AS driver_name,u.school,
 t.seats-COALESCE((SELECT SUM(b.seats) FROM bookings b WHERE b.trip=t.id AND b.status='confirmed'),0) AS available
 FROM trips t JOIN users u ON u.id=t.driver`;
function json(res,status,data) {res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'});res.end(JSON.stringify(data));}
const staticFiles={'/':'index.html','/app.js':'app.js','/style.css':'style.css'};
http.createServer(async(req,res)=>{
  try {
    const url=new URL(req.url,'http://localhost'), p=url.pathname, method=req.method;
    if(!p.startsWith('/api/')) {
      const file=staticFiles[p] || (p.startsWith('/pages/')?'index.html':null);
      if(!file) return json(res,404,{error:'Page introuvable.'});
      const ext=path.extname(file);
      res.writeHead(200,{'Content-Type':({'.html':'text/html','.js':'text/javascript','.css':'text/css'})[ext]+'; charset=utf-8'});
      return res.end(readFileSync(path.join(root,'frontend',file)));
    }
    if(p==='/api/register'&&method==='POST') {
      const d=await body(req), name=clean(d.name),email=clean(d.email).toLowerCase(),school=clean(d.school),password=String(d.password||''),role=clean(d.role)||'passenger';
      if(!name||!school||!/^\S+@\S+\.\S+$/.test(email)||password.length<8)fail(422,'Renseignez tous les champs et un mot de passe de 8 caractères minimum.');
      if(!['passenger','driver','admin'].includes(role))fail(422,'Rôle invalide.');
      if(role==='admin'&&(!process.env.CALLKACEM_ADMIN_CODE||d.adminCode!==process.env.CALLKACEM_ADMIN_CODE))fail(403,'Code administrateur incorrect ou non configuré.');
      if(db.prepare('SELECT id FROM users WHERE email=?').get(email))fail(409,'Cette adresse est déjà utilisée.');
      const id=Number(db.prepare('INSERT INTO users(name,email,school,password,role) VALUES(?,?,?,?,?)').run(name,email,school,passwordHash(password),role).lastInsertRowid);
      const user=db.prepare('SELECT * FROM users WHERE id=?').get(id);session(res,user);return json(res,201,{user:publicUser(user)});
    }
    if(p==='/api/login'&&method==='POST') {
      const d=await body(req),u=db.prepare('SELECT * FROM users WHERE email=?').get(clean(d.email).toLowerCase());
      if(!u||!matches(String(d.password||''),u.password))fail(401,'Identifiants incorrects.');
      session(res,u);return json(res,200,{user:publicUser(u)});
    }
    if(p==='/api/me'&&method==='GET')return json(res,200,{user:current(req)?publicUser(current(req)):null});
    if(p==='/api/logout'&&method==='POST') {
      const token=(req.headers.cookie||'').split('; ').find(x=>x.startsWith('ck_session='))?.slice(11);
      sessions.delete(token);res.setHeader('Set-Cookie','ck_session=; Max-Age=0; HttpOnly; SameSite=Lax; Path=/');return json(res,200,{ok:true});
    }
    if (p==='/api/trips' && method==='GET') {
      const u=requireUser(req), q=url.searchParams;
      const date=clean(q.get('date')), time=clean(q.get('time'));
      if ((date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) || (time && !/^([01]\d|2[0-3]):[0-5]\d$/.test(time))) {
        fail(422,'Date ou heure invalide.');
      }
      let formatter;
      if (date || time) {
        try {
          formatter=new Intl.DateTimeFormat('en-GB',{
            timeZone:clean(q.get('timeZone')) || Intl.DateTimeFormat().resolvedOptions().timeZone,
            year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'
          });
        } catch { fail(422,'Fuseau horaire invalide.'); }
      }
      const trips=db.prepare(tripQuery+" WHERE u.school=? AND t.status='open' AND t.departure>? AND t.origin LIKE ? AND t.destination LIKE ? ORDER BY t.departure")
        .all(u.school,new Date().toISOString(),'%'+clean(q.get('origin'))+'%','%'+clean(q.get('destination'))+'%')
        .filter(t=>{
          if (t.available>0 && t.available<Math.max(1,Number(q.get('seats'))||1)) return false;
          if (!formatter) return true;
          const parts=Object.fromEntries(formatter.formatToParts(new Date(t.departure)).map(p=>[p.type,p.value]));
          return (!date || date===parts.year+'-'+parts.month+'-'+parts.day) &&
                 (!time || time===parts.hour+':'+parts.minute);
        });
      return json(res,200,{trips});
    }
    if(p==='/api/trips'&&method==='POST') {
      const u=requireUser(req),d=await body(req),origin=clean(d.origin),destination=clean(d.destination),seats=Number(d.seats),date=new Date(d.departure);
      if(u.role!=='driver')fail(403,'Un compte conducteur est requis.');
      if(!origin||!destination||origin.toLowerCase()===destination.toLowerCase()||!Number.isInteger(seats)||seats<1||seats>9||!Number.isFinite(date.getTime())||date.getTime()<=Date.now())fail(422,'Vérifiez les lieux, la date future et les places (1 à 9).');
      const id=Number(db.prepare("INSERT INTO trips(driver,origin,destination,departure,seats,status) VALUES(?,?,?,?,?,'pending')").run(u.id,origin,destination,date.toISOString(),seats).lastInsertRowid);
      return json(res,201,{id});
    }
    if(p==='/api/admin/trips'&&method==='GET') {
      const u=requireUser(req);if(u.role!=='admin')fail(403,'Accès réservé à l’administration.');
      return json(res,200,{trips:db.prepare(tripQuery+" WHERE t.status='pending' ORDER BY t.departure").all()});
    }
    const decision=p.match(/^\/api\/admin\/trips\/(\d+)$/);
    if(decision&&method==='POST') {
      const u=requireUser(req);if(u.role!=='admin')fail(403,'Accès réservé à l’administration.');
      const d=await body(req),status=d.status;
      if(!['open','rejected'].includes(status))fail(422,'Décision invalide.');
      const t=db.prepare(tripQuery+' WHERE t.id=?').get(Number(decision[1]));
      if(!t||t.status!=='pending')fail(404,'Demande introuvable.');
      if(status==='open'&&t.departure<=new Date().toISOString())fail(422,'La date de départ est passée.');
      db.prepare("UPDATE trips SET status=? WHERE id=? AND status='pending'").run(status,t.id);
      return json(res,200,{ok:true});
    }
    if(p==='/api/bookings'&&method==='POST') {
      const u=requireUser(req),d=await body(req),seats=Number(d.seats);
      if(u.role!=='passenger')fail(403,'Un compte passager est requis.');
      if(!Number.isInteger(seats)||seats<1||seats>9)fail(422,'Nombre de places invalide.');
      db.exec('BEGIN IMMEDIATE');
      try {
        const t=db.prepare(tripQuery+' WHERE t.id=?').get(Number(d.trip));
        if(!t||t.school!==u.school||t.status!=='open'||t.departure<=new Date().toISOString())fail(404,'Trajet indisponible.');
        if(t.driver===u.id)fail(422,'Vous ne pouvez pas réserver votre trajet.');
        if(t.available<=0)fail(409,'Trajet non disponible : complet.');
        if(t.available<seats)fail(409,'Places insuffisantes.');
        if(db.prepare('SELECT id FROM bookings WHERE trip=? AND passenger=?').get(t.id,u.id))fail(409,'Réservation déjà enregistrée.');
        const id=Number(db.prepare('INSERT INTO bookings(trip,passenger,seats) VALUES(?,?,?)').run(t.id,u.id,seats).lastInsertRowid);
        db.exec('COMMIT');return json(res,201,{id});
      } catch(e) {db.exec('ROLLBACK');throw e;}
    }
    if(p==='/api/history'&&method==='GET') {
      const u=requireUser(req);
      const trips=db.prepare(tripQuery+' WHERE t.driver=? ORDER BY t.departure DESC').all(u.id);
      const bookings=db.prepare(`SELECT b.*,t.origin,t.destination,t.departure,t.driver,u.name AS driver_name,r.rating,r.comment FROM bookings b JOIN trips t ON t.id=b.trip JOIN users u ON u.id=t.driver LEFT JOIN reviews r ON r.booking=b.id WHERE b.passenger=? ORDER BY t.departure DESC`).all(u.id);
      return json(res,200,{trips,bookings});
    }
    if(p==='/api/reviews'&&method==='POST') {
      const u=requireUser(req),d=await body(req),rating=Number(d.rating),comment=clean(d.comment);
      const b=db.prepare('SELECT b.*,t.departure FROM bookings b JOIN trips t ON t.id=b.trip WHERE b.id=?').get(Number(d.booking));
      if(!b||b.passenger!==u.id||b.status!=='confirmed'||b.departure>=new Date().toISOString())fail(422,'Avis disponible après le trajet pour le passager.');
      if(!Number.isInteger(rating)||rating<1||rating>5||!comment)fail(422,'Note et commentaire requis.');
      if(db.prepare('SELECT id FROM reviews WHERE booking=?').get(b.id))fail(409,'Avis déjà enregistré.');
      db.prepare('INSERT INTO reviews(booking,rating,comment) VALUES(?,?,?)').run(b.id,rating,comment);
      return json(res,201,{ok:true});
    }
    if(p==='/api/reviews'&&method==='GET') {
      const u=requireUser(req);
      return json(res,200,{reviews:db.prepare(`SELECT r.*,u.name AS driver_name FROM reviews r JOIN bookings b ON b.id=r.booking JOIN trips t ON t.id=b.trip JOIN users u ON u.id=t.driver WHERE u.school=?`).all(u.school)});
    }
    return json(res,404,{error:'Route inconnue.'});
  } catch(e) {return json(res,e.status||500,{error:e.status?e.message:'Erreur du serveur.'});}
}).listen(Number(process.env.PORT||3000),'127.0.0.1',()=>console.log('CallKacem disponible sur http://127.0.0.1:'+(process.env.PORT||3000)));
