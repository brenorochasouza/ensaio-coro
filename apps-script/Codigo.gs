/* Ensaio do Coro: servidor no Google Apps Script, com os arquivos no Google Drive.
   1. Rode a função "instalar" uma vez. Ela cria a pasta, copia tudo e mostra a chave.
   2. Implante como app da Web (executar como você, acesso de qualquer pessoa).
   Só quem tem a chave lê ou altera. Arquivo excluído vai para a lixeira do Drive. */

var PASTA = 'Ensaio do Coro';
var TIPOS = { bg: 'Base', voz: 'Minha voz', pdf: 'Partitura' };
var CAMPOS = {
  apresentacoes: ['id', 'nome', 'data', 'local'],
  musicas: ['id', 'apresentacao_id', 'titulo', 'bg_path', 'voz_path', 'pdf_path']
};

/* ---------- Instalação e cópia ---------- */
function instalar() {
  var p = PropertiesService.getScriptProperties();
  if (!p.getProperty('CHAVE')) p.setProperty('CHAVE', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
  pasta_();
  var r = copiarDoSupabase_();
  Logger.log(r.texto);
  if (r.faltam) { Logger.log('AINDA FALTAM ARQUIVOS. Rode "instalar" de novo.'); return; }
  Logger.log('TUDO COPIADO. Chave do app (copie a linha abaixo):');
  Logger.log(p.getProperty('CHAVE'));
}

function copiarDoSupabase_() {
  var inicio = Date.now(), base = 'https://vbuzdissrgabtvscfhdj.supabase.co';
  // Chave pública, usada só nesta cópia.
  var cab = { apikey: 'sb_publishable_Jcf2-6te7QaT7n522XskHw_LcbDJf9J' };
  var pedir = function (caminho, corpo) {
    var o = { headers: cab };
    if (corpo) { o.method = 'post'; o.contentType = 'application/json'; o.payload = JSON.stringify(corpo); }
    return UrlFetchApp.fetch(base + caminho, o);
  };
  var ap = JSON.parse(pedir('/rest/v1/coro_apresentacoes?select=*').getContentText());
  var mu = JSON.parse(pedir('/rest/v1/coro_musicas?select=*').getContentText());
  var lista = [];
  var andar = function (prefixo) {
    JSON.parse(pedir('/storage/v1/object/list/coro', { prefix: prefixo, limit: 1000 }).getContentText()).forEach(function (o) {
      var c = (prefixo ? prefixo + '/' : '') + o.name;
      if (!o.id) andar(c); else lista.push({ path: c, size: o.metadata.size, mime: o.metadata.mimetype, md5: String(o.metadata.eTag).replace(/"/g, '') });
    });
  };
  andar('');
  var d = ler_();
  ap.forEach(function (x) { if (!achar_(d.apresentacoes, x.id)) d.apresentacoes.push(x); });
  mu.forEach(function (x) { if (!achar_(d.musicas, x.id)) d.musicas.push(x); });
  gravar_(d);
  var ok = 0, bytes = 0, faltam = 0;
  lista.forEach(function (a) {
    if (d.arquivos[a.path]) { ok++; bytes += a.size; return; }
    if (Date.now() - inicio > 270000) { faltam++; return; }
    var b = pedir('/storage/v1/object/authenticated/coro/' + a.path.split('/').map(encodeURIComponent).join('/')).getContent();
    if (b.length !== a.size || md5_(b) !== a.md5) { faltam++; Logger.log('Não conferiu: ' + a.path); return; }
    guardar_(d, a.path, Utilities.newBlob(b, a.mime, a.path.split('/').pop()));
    gravar_(d); ok++; bytes += a.size;
  });
  d.musicas.forEach(function (m) { renomear_(d, m); });
  var texto = 'Apresentações: ' + d.apresentacoes.length + '. Músicas: ' + d.musicas.length +
    '. Arquivos: ' + ok + ' de ' + lista.length + ', ' + bytes + ' bytes.';
  d.copia = { em: new Date().toISOString(), texto: texto, faltam: faltam };
  gravar_(d);
  return { texto: texto, faltam: faltam };
}
function md5_(bytes) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, bytes)
    .map(function (b) { return ('0' + (b & 255).toString(16)).slice(-2); }).join('');
}

/* ---------- Atendimento ao app ---------- */
function doGet() { return ContentService.createTextOutput('Ensaio do Coro: servidor no ar.'); }

function doPost(e) {
  var r;
  try {
    var q = JSON.parse(e.postData.contents);
    var chave = PropertiesService.getScriptProperties().getProperty('CHAVE');
    if (!chave || q.chave !== chave) throw new Error('Chave do app inválida.');
    if (!Object.prototype.hasOwnProperty.call(ACOES, q.acao)) throw new Error('Ação desconhecida.');
    if (q.acao === 'listar' || q.acao === 'baixar') r = { ok: true, dados: ACOES[q.acao](q, ler_()) };
    else {
      var trava = LockService.getScriptLock(); trava.waitLock(30000);
      try { var d = ler_(); var v = ACOES[q.acao](q, d); gravar_(d); r = { ok: true, dados: v }; }
      finally { trava.releaseLock(); }
    }
  } catch (err) { r = { ok: false, erro: String(err && err.message || err) }; }
  return ContentService.createTextOutput(JSON.stringify(r)).setMimeType(ContentService.MimeType.JSON);
}

var ACOES = {
  listar: function (q, d) { return { apresentacoes: d.apresentacoes, musicas: d.musicas }; },
  baixar: function (q, d) {
    var id = d.arquivos[q.path]; if (!id) throw new Error('Arquivo não encontrado.');
    var b = DriveApp.getFileById(id).getBlob();
    return { mime: b.getContentType(), b64: Utilities.base64Encode(b.getBytes()) };
  },
  enviar: function (q, d) {
    if (!/^[\w.\/-]{1,300}$/.test(q.path || '')) throw new Error('Nome de arquivo inválido.');
    if (d.arquivos[q.path] && !q.trocar) throw new Error('Arquivo já existe.');
    var antigo = d.arquivos[q.path];
    guardar_(d, q.path, Utilities.newBlob(Utilities.base64Decode(q.b64), q.mime, q.path.split('/').pop()));
    if (antigo) lixo_(antigo);
    var m = d.musicas.filter(function (x) { return x.pdf_path && x.pdf_path + '.anot.json' === q.path; })[0];
    if (m) renomear_(d, m, q.path);
    return true;
  },
  remover: function (q, d) { (q.paths || []).forEach(function (p) { apagar_(d, p); }); return true; },
  inserir: function (q, d) {
    var t = tabela_(d, q.tabela), x = campos_(q.tabela, q.linha);
    if (!x.id || achar_(t, x.id)) throw new Error('Registro inválido.');
    if (q.tabela === 'musicas' && !achar_(d.apresentacoes, x.apresentacao_id)) throw new Error('Apresentação não encontrada.');
    x.criado_em = new Date().toISOString(); t.push(x);
    if (q.tabela === 'musicas') renomear_(d, x);
    return true;
  },
  atualizar: function (q, d) {
    var x = achar_(tabela_(d, q.tabela), q.id); if (!x) throw new Error('Registro não encontrado.');
    var n = campos_(q.tabela, q.linha); delete n.id;
    Object.keys(n).forEach(function (k) { x[k] = n[k]; });
    if (q.tabela === 'musicas') renomear_(d, x);
    return true;
  },
  excluir: function (q, d) {
    tabela_(d, q.tabela);
    var fora = function (m) { return q.tabela === 'musicas' ? m.id === q.id : m.apresentacao_id === q.id; };
    d.musicas.filter(fora).forEach(function (m) {
      [m.bg_path, m.voz_path, m.pdf_path, m.pdf_path && m.pdf_path + '.anot.json'].forEach(function (p) { if (p) apagar_(d, p); });
    });
    d.musicas = d.musicas.filter(function (m) { return !fora(m); });
    if (q.tabela === 'apresentacoes') d.apresentacoes = d.apresentacoes.filter(function (a) { return a.id !== q.id; });
    return true;
  }
};

/* ---------- Dados e Drive ---------- */
function tabela_(d, t) { if (t !== 'apresentacoes' && t !== 'musicas') throw new Error('Tabela inválida.'); return d[t]; }
function achar_(l, id) { return l.filter(function (x) { return x.id === id; })[0]; }
function campos_(t, o) { var r = {}; CAMPOS[t].forEach(function (k) { if (o && k in o) r[k] = o[k]; }); return r; }
function pasta_() {
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('PASTA');
  if (id) return DriveApp.getFolderById(id);
  var f = DriveApp.createFolder(PASTA); p.setProperty('PASTA', f.getId()); return f;
}
function ler_() {
  var id = PropertiesService.getScriptProperties().getProperty('DADOS');
  if (!id) return { apresentacoes: [], musicas: [], arquivos: {} };
  return JSON.parse(DriveApp.getFileById(id).getBlob().getDataAsString('UTF-8'));
}
function gravar_(d) {
  var p = PropertiesService.getScriptProperties(), id = p.getProperty('DADOS'), t = JSON.stringify(d);
  if (id) DriveApp.getFileById(id).setContent(t);
  else p.setProperty('DADOS', pasta_().createFile('dados do app (não apagar).json', t, 'application/json').getId());
}
function guardar_(d, path, blob) { d.arquivos[path] = pasta_().createFile(blob).getId(); }
function lixo_(id) { try { DriveApp.getFileById(id).setTrashed(true); } catch (e) {} }
function apagar_(d, path) { if (d.arquivos[path]) { lixo_(d.arquivos[path]); delete d.arquivos[path]; } }
// Dá nome legível no Drive: "Noite Feliz - Partitura.pdf".
function renomear_(d, m, soEste) {
  ['bg', 'voz', 'pdf'].forEach(function (k) {
    var p = m[k + '_path']; if (!p) return;
    [[p, TIPOS[k] + '.' + p.split('.').pop()], [p + '.anot.json', 'Anotações da partitura.json']].forEach(function (x) {
      if (!d.arquivos[x[0]] || (soEste && soEste !== x[0])) return;
      var f = DriveApp.getFileById(d.arquivos[x[0]]), n = m.titulo + ' - ' + x[1];
      if (f.getName() !== n) f.setName(n);
    });
  });
}
