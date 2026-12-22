// Histórico do lead do pré-checkout (Direcionamento de Carreira)
// A automação da Clint manda e-mail e telefone do lead que entrou em "Pré-checkout (10 min)".
// Este serviço procura respostas antigas desse lead nos formulários do Typeform,
// calcula o score com a mesma regra do Funil Rota e grava no card do Funil DC:
// score, faixa, produto indicado, motivo e um resumo das respostas.
// Precisa da variável de ambiente TYPEFORM_TOKEN (token pessoal com leitura de respostas).

const { calcular } = require('./score');

const SECRET = 'rota-score-7Kq2Vx9m';

// Webhooks das integrações "[Histórico] ... <> Clint" no Funil DC
const WEBHOOKS = {
  A: 'https://functions-api.clint.digital/endpoints/integration/webhook/754b7f3f-1d69-4e95-a305-565c94556d8b',
  B: 'https://functions-api.clint.digital/endpoints/integration/webhook/4300a18b-1ddb-4893-b3ba-3931e38b231a',
  C: 'https://functions-api.clint.digital/endpoints/integration/webhook/58f98d93-7119-457a-9a8e-757a67b4dea0',
  D: 'https://functions-api.clint.digital/endpoints/integration/webhook/08a3257f-97bc-429c-b44e-0976a9e37900',
  SEM: 'https://functions-api.clint.digital/endpoints/integration/webhook/4c72a974-d68e-42c4-a021-3e2eae56308a',
};

const FAIXA_LABEL = { A: 'A - Prioridade', B: 'B - Rota', C: 'C - Direcionamento', D: 'D - Lead fraco' };

// Formulários consultados, do mais novo para o mais antigo
const FORMS = {
  VVX6zPYY: 'Presente da Live DC',
  hwJyKI81: 'VSL Fechada Rota',
  rR8G1SU4: 'Rota Instagram',
  egug19r3: 'Live Rota 7/dez',
  lMf9MKhe: 'Live DC 23/nov',
  Pi9wnuKA: 'Live Rota 9/nov',
  XBbEhtie: 'Live DC 27/out',
  kPNiocNp: 'Live Rota 13/out',
  MKOvvVwm: 'Live Rota 21/set',
  oZrJte4H: 'Live Rota 10/ago',
  FSr1b0jt: 'Live Rota 20/jul',
  ErGF6Qzt: 'Inscrição Funil Rota',
  ewhU38Ez: 'Inscrição X1 Rota',
  FS9ZsjhB: 'Inscrição Rota Live',
  VNXpMT7b: 'Inscrição 2 Rota',
  QM7OhuwT: 'Peneira Online V2 (Léo Z)',
  K5Fun0BH: 'Peneira Online V2',
};

const TF = 'https://api.typeform.com';

function norm(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
}
function digits(s) { return String(s || '').replace(/\D/g, ''); }
const sleep = ms => new Promise(r => setTimeout(r, ms));

// GET no Typeform com nova tentativa em caso de limite (429)
async function tf(path) {
  for (let i = 0; i < 4; i++) {
    const r = await fetch(TF + path, { headers: { Authorization: `Bearer ${process.env.TYPEFORM_TOKEN}` } });
    if (r.status === 429) { await sleep(700 * (i + 1)); continue; }
    if (!r.ok) return null;
    return r.json();
  }
  return null;
}

// Roda as tarefas de 2 em 2 (limite do Typeform: 2 requisições por segundo)
async function emPares(itens, fn) {
  const out = [];
  for (let i = 0; i < itens.length; i += 2) {
    const lote = itens.slice(i, i + 2);
    const t0 = Date.now();
    out.push(...(await Promise.all(lote.map(fn))));
    const dt = Date.now() - t0;
    if (i + 2 < itens.length && dt < 1050) await sleep(1050 - dt);
  }
  return out;
}

async function buscar(query) {
  const ids = Object.keys(FORMS);
  const res = await emPares(ids, async id => {
    const j = await tf(`/forms/${id}/responses?page_size=5&query=${encodeURIComponent(query)}`);
    return (j && j.items || []).map(it => ({ form: id, it }));
  });
  return res.flat();
}

function valor(a) {
  if (!a) return '';
  if (a.choice) return a.choice.label || a.choice.other || '';
  if (a.choices) return (a.choices.labels || []).concat(a.choices.other ? [a.choices.other] : []).join(', ');
  if (a.date) { const m = String(a.date).match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? `${m[3]}/${m[2]}/${m[1]}` : String(a.date); }
  for (const k of ['text', 'email', 'phone_number', 'number', 'url', 'boolean', 'file_url']) {
    if (a[k] != null) return k === 'boolean' ? (a[k] ? 'Sim' : 'Não') : String(a[k]);
  }
  return '';
}

// Valor mensal citado na pergunta de capacidade ("12x de R$ 1990" ou "R$ 23.880")
function mensalDaPergunta(titulo) {
  const nums = (String(titulo).match(/\d{1,3}(?:\.\d{3})+|\d+/g) || []).map(x => Number(x.replace(/\./g, '')));
  const total = nums.find(n => n >= 10000);
  if (total) return Math.round(total / 12);
  const mens = nums.filter(n => n >= 100 && n < 10000);
  return mens.length ? Math.max(...mens) : null;
}

// Traduz uma resposta do Typeform para as chaves que o score usa
function mapear(titulo, v, d, info, ref) {
  const t = norm(titulo);
  // Form do Presente da Live: mapeia pelo ref, que não muda se o título for editado
  if (ref === 'capacidade_mensal') { if (v && !d.rota_quanto_pode_investir) d.rota_quanto_pode_investir = v; return; }
  if (ref === 'assistiu_live') { if (v && !info.assistiu) info.assistiu = v; return; }
  if (ref === 'motivo_nao_inscricao') { if (v && !info.motivo) info.motivo = v; return; }
  const set = (k, val) => { if (val && !d[k]) d[k] = val; };
  const setI = (k, val) => { if (val && !info[k]) info[k] = val; };

  if (t.includes('profiss')) set('rota_profissao', v);
  else if (t.includes('faixa de renda')) set('rota_renda', v);
  else if (t.includes('desembolsou') || t.includes('ja investiu')) set('rota_ja_investiu', v);
  else if (t.includes('frequencia')) set('rota_frequencia_treino', v);
  else if (t.includes('acompanhamento fisico')) set('acompanhamento_fisico', v);
  else if (t.includes('video')) set('rota_video', v);
  else if (t.includes('apoio da familia')) set('pen_apoio_familia', v);
  else if (t.includes('quanto voce pode investir') || t.includes('investir por mes') || (t.includes('quanto') && t.includes('investir'))) set('rota_quanto_pode_investir', v);
  else if (t.includes('assistiu')) setI('assistiu', v);
  else if (t.includes('impediu')) setI('motivo', v);
  else if (t.includes('disponive') && t.includes('investimento')) {
    // "Sim" vale conforme o preço que a pergunta citava
    if (d.rota_tem_investimento || d.rota_quanto_pode_investir) return;
    const mensal = mensalDaPergunta(titulo);
    if (norm(v).startsWith('sim') && mensal != null && mensal < 1900) {
      d.rota_tem_investimento = 'Não';
      d.rota_quanto_pode_investir = `Tem R$ ${mensal}/mês (disse sim para 12x de R$ ${mensal})`;
    } else d.rota_tem_investimento = v;
  }
  else if (t.includes('nome completo do atleta')) setI('atleta', v);
  else if (t.includes('data de nascimento')) setI('nascimento', v);
  else if (t.includes('idade atual')) setI('idade', v);
  else if (t.includes('posicao principal')) setI('posicao', v);
  else if (t.includes('treina atualmente') || t.includes('onde o atleta treina')) setI('treina', v);
  else if (t === 'se sim, qual?' || t.includes('nome do clube')) setI('clube', v);
  else if (t.includes('parentesco') || t.startsWith('voce e')) setI('parentesco', v);
  else if (t.includes('cidade onde')) setI('cidade', v);
}

function dataBR(iso) {
  const d = new Date(iso);
  return isNaN(d) ? '' : d.toLocaleDateString('pt-BR', { timeZone: 'America/Sao_Paulo' });
}

async function historico(email, phone) {
  let achados = email ? await buscar(email.toLowerCase()) : [];
  if (!achados.length && phone) {
    let p = digits(phone);
    if (p.length === 10 || p.length === 11) p = '55' + p;
    if (p.length >= 12) achados = await buscar('+' + p);
  }
  if (!achados.length) return null;

  // Mais recente primeiro
  achados.sort((a, b) => new Date(b.it.submitted_at) - new Date(a.it.submitted_at));

  // Títulos das perguntas (só dos formulários onde o lead apareceu)
  const forms = [...new Set(achados.map(x => x.form))];
  const defs = {};
  await emPares(forms, async id => {
    const f = await tf(`/forms/${id}`);
    const map = {};
    const walk = fs => (fs || []).forEach(x => { map[x.id] = x.title; if (x.properties && x.properties.fields) walk(x.properties.fields); });
    walk(f && f.fields);
    defs[id] = map;
  });

  const d = {};
  const info = {};
  for (const { form, it } of achados) {
    for (const a of it.answers || []) {
      const titulo = defs[form] && defs[form][a.field && a.field.id];
      if (titulo) mapear(titulo, valor(a), d, info, a.field && a.field.ref);
    }
  }

  const fontes = [];
  const vistos = new Set();
  for (const { form, it } of achados) {
    const k = form + dataBR(it.submitted_at);
    if (vistos.has(k)) continue;
    vistos.add(k);
    fontes.push(`${FORMS[form]} (${dataBR(it.submitted_at)})`);
  }

  const partes = [`Preencheu: ${fontes.slice(0, 5).join(', ')}`];
  if (d.rota_profissao) partes.push(`Profissão: ${d.rota_profissao}`);
  if (d.rota_renda) partes.push(`Renda: ${d.rota_renda}`);
  if (d.rota_ja_investiu) partes.push(`Já investiu: ${d.rota_ja_investiu}`);
  if (d.rota_tem_investimento) partes.push(`Tem o valor: ${d.rota_tem_investimento}`);
  if (d.rota_quanto_pode_investir) partes.push(`Pode investir: ${d.rota_quanto_pode_investir}`);
  const atleta = [info.atleta, info.idade ? `${info.idade} anos` : info.nascimento, info.posicao, info.cidade].filter(Boolean).join(', ');
  if (atleta) partes.push(`Atleta: ${atleta}`);
  if (info.treina || info.clube) partes.push(`Treina: ${[info.treina, info.clube].filter(Boolean).join(' / ')}`);
  if (d.rota_frequencia_treino) partes.push(`Frequência: ${d.rota_frequencia_treino}`);
  if (info.parentesco) partes.push(`Quem preencheu: ${info.parentesco}`);
  if (info.assistiu) partes.push(`Live: ${info.assistiu}`);
  if (info.motivo) partes.push(`Por que não se inscreveu: ${info.motivo}`);

  return { d, texto: partes.join(' | ') };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'GET') return res.status(200).json({ ok: true, service: 'historico-dc', token: !!process.env.TYPEFORM_TOKEN });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });

  const key = req.headers['x-score-key'] || (req.query && req.query.key);
  if (key !== SECRET) return res.status(401).json({ error: 'unauthorized' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const flat = {};
  (function walk(o) { for (const [k, v] of Object.entries(o || {})) { if (v && typeof v === 'object') walk(v); else if (!flat[k]) flat[k] = v; } })(body);
  const email = String(flat.email || flat.contact_email || '').trim();
  const phone = String(flat.phone || flat.telefone || flat.contact_phone || '').trim();
  if (!email && !phone) return res.status(400).json({ error: 'sem email/telefone' });

  let payload, destino;
  try {
    const h = await historico(email, phone);
    if (!h) {
      destino = 'SEM';
      payload = { email, phone, historico: 'Sem histórico: nunca preencheu formulário da Peneira, Rota ou Live com este e-mail ou telefone. Lead frio.' };
    } else {
      const r = calcular(h.d);
      destino = r.faixa;
      payload = { email, phone, score: r.score, faixa: FAIXA_LABEL[r.faixa], produto: r.produto, motivo: r.motivo, historico: h.texto };
    }
  } catch (e) {
    destino = 'SEM';
    payload = { email, phone, historico: 'Não foi possível consultar o histórico agora. Verifique o card antigo do contato.' };
  }

  const dry = req.query && req.query.dry === '1';
  if (!dry && WEBHOOKS[destino]) {
    const resp = await fetch(WEBHOOKS[destino], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    payload.clint_status = resp.status;
  }
  payload.destino = destino;
  return res.status(200).json(payload);
};
