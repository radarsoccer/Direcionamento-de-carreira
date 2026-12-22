// Presente da Live (Direcionamento de Carreira)
// O Typeform envia cada resposta do form "Presente da Live" para cá.
// Só seguem para a Clint os pais/responsáveis que ainda NÃO se inscreveram.
// Atletas e quem já se inscreveu ficam de fora (só recebem o material).
// Na Clint, a integração cria o card no Funil DC (Base) com a tag [DC][INSCRITOS]
// ou, se o lead já tem card no Funil DC, só atualiza e adiciona a tag, sem mudar etapa nem dono.

const SECRET = 'rota-score-7Kq2Vx9m';
const CLINT = 'https://functions-api.clint.digital/endpoints/integration/webhook/ab38372b-0aef-4001-aa68-6f9de7b59a45';
const FORM_ID = 'VVX6zPYY';

function norm(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

// Procura a lista de respostas em qualquer formato de payload do Typeform
function acharRespostas(obj) {
  if (!obj || typeof obj !== 'object') return null;
  if (Array.isArray(obj.answers)) return obj;
  for (const v of Object.values(obj)) {
    const r = acharRespostas(v);
    if (r) return r;
  }
  return null;
}

function valor(a) {
  if (a.choice) return a.choice.label || a.choice.other || '';
  if (a.choices) return (a.choices.labels || []).join(', ');
  for (const k of ['text', 'email', 'phone_number', 'number', 'date']) if (a[k] != null) return String(a[k]);
  return '';
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ ok: true, service: 'inscritos-presente-live' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const key = (req.query && req.query.key) || req.headers['x-score-key'];
  if (key !== SECRET) return res.status(401).json({ error: 'unauthorized' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const fr = acharRespostas(body);
  if (!fr) return res.status(200).json({ ignorado: 'sem respostas' });
  if (fr.form_id && fr.form_id !== FORM_ID) return res.status(200).json({ ignorado: 'outro form' });

  const r = {};
  for (const a of fr.answers) {
    const ref = a.field && a.field.ref;
    if (ref) r[ref] = valor(a);
  }

  if (norm(r.quem_preenche).includes('atleta (jogador)') || norm(r.quem_preenche).startsWith('sou o atleta'))
    return res.status(200).json({ ignorado: 'atleta' });
  if (norm(r.inscrito_dc) === 'sim') return res.status(200).json({ ignorado: 'ja inscrito' });
  if (!r.email_address && !r.telefone) return res.status(200).json({ ignorado: 'sem contato' });

  const payload = {
    name: r.nome || '',
    email: (r.email_address || '').toLowerCase(),
    phone: r.telefone || '',
    assistiu: r.assistiu_live || '',
    motivo: r.motivo_nao_inscricao || '',
    capacidade: r.capacidade_mensal || '',
  };

  const resp = await fetch(CLINT, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  return res.status(200).json({ enviado: true, clint_status: resp.status });
};
