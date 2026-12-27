// Forms de Live (captação de leads para o comercial)
// O Typeform envia cada resposta para cá. Atletas ficam de fora; pais/responsáveis seguem para a Clint.
// Na Clint, o lead entra no Funil Rota (Base) com a tag da Live. As automações que já existem fazem o resto:
// calculam o score, mandam faixa C ou D para o Funil DC e distribuem entre Lourenço e Lucas.
// Para uma Live nova: crie o form com os mesmos refs e acrescente uma linha em FORMS.

const SECRET = 'rota-score-7Kq2Vx9m';
const BASE = 'https://functions-api.clint.digital/endpoints/integration/webhook/';

const FORMS = {
  uBqbtril: BASE + 'e33840d6-f707-4538-b81f-ddc6cc0ab4b0', // Live Tira-Dúvidas 27/12 - Mentoria Simba
};

function norm(s) {
  return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
}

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
  if (a.choices) return (a.choices.labels || []).concat(a.choices.other ? [a.choices.other] : []).join(', ');
  for (const k of ['text', 'email', 'phone_number', 'number', 'date']) if (a[k] != null) return String(a[k]);
  return '';
}

module.exports = async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).json({ ok: true, service: 'live-leads', forms: Object.keys(FORMS) });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });
  const key = (req.query && req.query.key) || req.headers['x-score-key'];
  if (key !== SECRET) return res.status(401).json({ error: 'unauthorized' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const fr = acharRespostas(body);
  if (!fr) return res.status(200).json({ ignorado: 'sem respostas' });
  const destino = FORMS[fr.form_id];
  if (!destino) return res.status(200).json({ ignorado: 'form nao configurado', form_id: fr.form_id });

  const r = {};
  for (const a of fr.answers) {
    const ref = a.field && a.field.ref;
    if (ref) r[ref] = valor(a);
  }

  if (norm(r.quem_preenche).startsWith('sou o atleta')) return res.status(200).json({ ignorado: 'atleta' });
  if (!r.email_address && !r.telefone) return res.status(200).json({ ignorado: 'sem contato' });

  const payload = {
    name: r.nome || '',
    email: (r.email_address || '').toLowerCase(),
    phone: r.telefone || '',
    nome_atleta: r.nome_atleta || '',
    idade_atleta: r.idade_atleta || '',
    posicao: r.posicao || '',
    treina_onde: r.treina_onde || '',
    freq_treino: r.freq_treino || '',
    acompanhamento_fisico: r.acompanhamento_fisico || '',
    maior_desafio: r.maior_desafio || '',
    maior_desejo: r.maior_desejo || '',
    profissao: r.profissao || '',
    ja_investiu: r.ja_investiu || '',
    renda: r.renda || '',
    capacidade: r.capacidade_mensal || '',
  };

  const resp = await fetch(destino, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  return res.status(200).json({ enviado: true, clint_status: resp.status });
};
