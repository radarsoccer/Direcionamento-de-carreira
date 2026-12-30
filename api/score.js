// Calculadora de score dos leads do Funil Rota (Radar Soccer / Peneira Online)
// Recebe os dados do negócio enviados pela automação da Clint, calcula score,
// faixa, produto indicado e motivo, e grava de volta na Clint pelo webhook da faixa.

const WEBHOOKS = {
  A: 'https://functions-api.clint.digital/endpoints/integration/webhook/c815450f-9c3f-4063-988c-772c5b7cba79',
  B: 'https://functions-api.clint.digital/endpoints/integration/webhook/c001b173-5dc4-4c9f-aaf4-4b581f309a93',
  C: 'https://functions-api.clint.digital/endpoints/integration/webhook/a04f25bb-6ea6-47af-be97-19df7a99bd81',
  D: 'https://functions-api.clint.digital/endpoints/integration/webhook/a0f83bba-324e-4505-b0a8-984a59d7e688',
};
const SECRET = 'rota-score-7Kq2Vx9m';

const FAIXA_LABEL = { A: 'A - Prioridade', B: 'B - Rota', C: 'C - Direcionamento', D: 'D - Lead fraco' };

function norm(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().trim();
}

// Achata objetos aninhados: { deal: { email: 'x' } } -> { email: 'x' }
function flatten(obj, out = {}) {
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      if (v && typeof v === 'object' && !Array.isArray(v)) flatten(v, out);
      else if (out[k] == null || out[k] === '') out[k] = Array.isArray(v) ? v.join(', ') : v;
    }
  }
  return out;
}

// Primeiro valor preenchido entre as chaves (cada fonte usa uma chave diferente)
function pick(d, keys) {
  for (const k of keys) {
    const v = d[k];
    if (v != null && String(v).trim() !== '') return String(v).trim();
  }
  return '';
}

// Primeiro número de um texto em reais: "De R$ 10.000,00 até ..." -> 10000
function firstNumber(s) {
  const m = String(s).replace(/\s/g, '').match(/\d{1,3}(?:\.\d{3})+(?:,\d+)?|\d+(?:,\d+)?/);
  if (!m) return null;
  return Number(m[0].replace(/\./g, '').replace(',', '.'));
}

const PROF_RULES = [
  ['saude', 25, ['medic', 'dentist', 'odont', 'fisioter', 'psicolog', 'enfermeir', 'nutricion', 'farmaceut', 'veterinar', 'biomedic', 'cirurgi']],
  ['empresario', 20, ['empres', 'empreend', 'comerciant', 'socio', 'socia', 'proprietari', 'dono', 'lojist', 'investidor']],
  ['direito_financas', 20, ['advog', 'contad', 'juiz', 'promotor', 'economist', 'auditor', 'investiment', 'bancari', 'delegad']],
  ['engenharia_gestao', 10, ['engenh', 'gerente', 'diretor', 'executiv', 'gestor', 'administrad', 'analista', 'tecnologia', 'coordenador', 'supervisor', 'software', 'arquitet', 'consultor', 'piloto']],
];
function profissao(p) {
  const n = norm(p);
  if (!n) return null;
  for (const [nome, pts, kws] of PROF_RULES) if (kws.some(k => n.includes(k))) return { nome, pts };
  return { nome: 'outra', pts: 0 };
}

function pontosBase(d, motivo, flags) {
  let s = 0;

  // Quanto já investiu
  const gasto = pick(d, ['quanto_ja_investiu', 'rota_ja_investiu', 'live_quanto_ja_investiu']);
  if (gasto) {
    const g = norm(gasto);
    const n = firstNumber(gasto);
    let pts = 0;
    if (g.startsWith('nao') || g.startsWith('ate')) pts = 0;
    else if (g.startsWith('acima') || (n != null && n >= 10000)) pts = 30;
    else if (n != null && n >= 5000) pts = 20;
    else if (n != null && n >= 1000) pts = 5;
    s += pts;
    motivo.push(`Já investiu: ${gasto} (${pts >= 0 ? '+' : ''}${pts})`);
  }

  // Profissão
  const prof = pick(d, ['rota_profissao', 'pen_profissao_responsavel', 'live_profissao_responsavel', 'profissao_responsavel']);
  const pr = profissao(prof);
  if (pr) {
    s += pr.pts;
    motivo.push(`Profissão: ${prof} (+${pr.pts})`);
  }

  // Frequência de treino
  const freq = pick(d, ['rota_frequencia_treino', 'frequencia_treino']);
  if (freq) {
    const f = norm(freq);
    let pts = 0;
    if (f.startsWith('todos')) pts = 20;
    else if (f.startsWith('4 a 5')) pts = 10;
    else if (f.startsWith('1 vez')) { pts = -15; flags.fraco = 'treina 1 vez por semana ou menos'; }
    else if (f.includes('nao esta treinando')) { pts = -20; flags.fraco = 'não está treinando'; }
    s += pts;
    motivo.push(`Treino: ${freq} (${pts >= 0 ? '+' : ''}${pts})`);
  }

  // Acompanhamento físico (só Peneira)
  const acomp = pick(d, ['acompanhamento_fisico']);
  if (acomp) {
    const pts = norm(acomp).startsWith('sim') ? 10 : 0;
    s += pts;
    motivo.push(`Acompanhamento físico: ${acomp} (+${pts})`);
  }

  // Vídeo
  const video = pick(d, ['rota_video', 'video_classe_a']);
  if (video) {
    const v = norm(video);
    const pts = v.startsWith('sim') || v.startsWith('tenho') ? 5 : 0;
    s += pts;
    if (pts) motivo.push(`Tem vídeo (+5)`);
  }

  // Renda
  const renda = pick(d, ['rota_renda', 'pen_faixa_renda', 'live_faixa_renda', 'faixa_renda']);
  if (renda) {
    const r = norm(renda);
    const n = firstNumber(renda);
    let pts = 0;
    // Peso maior para a capacidade financeira da família (revisão de 29/12/2026)
    if (r.includes('sem renda')) pts = -20;
    else if (r.startsWith('acima') && n >= 20000) pts = 25;
    else if (n != null && n >= 10000) pts = 15;
    else if (n != null && n >= 5000) pts = 5;
    else if (r.startsWith('ate')) pts = -15;
    else if (n != null) pts = -5;
    s += pts;
    motivo.push(`Renda: ${renda} (${pts >= 0 ? '+' : ''}${pts})`);
  }

  // Apoio da família
  const apoio = norm(pick(d, ['pen_apoio_familia', 'live_apoio_familia', 'apoio_familia']));
  if (apoio && (apoio.includes('em parte') || apoio.includes('duvida'))) {
    s -= 10;
    flags.fraco = flags.fraco || 'apoio da família incompleto';
    motivo.push('Apoio da família incompleto (-10)');
  }

  return s;
}

// Capacidade declarada (VSL Fechada, Live, Instagram)
// Retorna: 'sim' | 'E' (900 a 1500/mês) | 'BCD' (200 a 900/mês) | 'baixa' (até 200 ou não pode) | null
function capacidade(d, motivo) {
  const tem = pick(d, ['rota_tem_investimento', 'live_tem_valor_investimento', 'tem_valor_investimento']);
  const quanto = pick(d, ['rota_quanto_pode_investir', 'live_quanto_pode_investir', 'quanto_pode_investir']);
  if (!tem && !quanto) return null;
  if (tem && norm(tem).startsWith('sim')) {
    motivo.unshift(`Capacidade: ${tem}`);
    return 'sim';
  }
  if (!quanto) {
    motivo.unshift(`Capacidade: ${tem}`);
    return 'baixa';
  }
  const q = norm(quanto);
  let cls;
  if (q.includes('nao posso')) cls = 'baixa';
  else {
    // pega o maior número do texto como teto mensal
    const nums = (String(quanto).match(/\d[\d.]*(?:,\d+)?/g) || []).map(x => Number(x.replace(/\./g, '').replace(',', '.')));
    let teto = nums.length ? Math.max(...nums) : null;
    if (teto != null && teto > 3000) teto = teto / 12; // valor total informado em vez de mensal
    if (teto == null) { motivo.unshift(`Quanto pode investir (resposta aberta): ${quanto}`); return null; }
    else if (teto > 900) cls = 'E';
    else if (teto > 200) cls = 'BCD';
    else cls = 'baixa';
  }
  motivo.unshift(cls === 'baixa' && q.includes('nao posso') ? 'Capacidade: não pode investir' : `Capacidade: não tem o valor cheio; pode ${quanto}`);
  return cls;
}

function calcular(d) {
  const motivo = [];
  const flags = {};
  const base = pontosBase(d, motivo, flags);
  const cap = capacidade(d, motivo);

  let faixa, produto, score = base;

  // Sinais fracos (treino raro, apoio incompleto) tiram pontos e impedem a faixa A,
  // mas não derrubam sozinhos o lead para D. O que manda é a capacidade financeira.
  if (cap) {
    if (cap === 'sim') { faixa = 'A'; produto = 'Rota'; score += 30; }
    else if (cap === 'E') { faixa = 'B'; produto = 'Rota com desconto'; score += 15; }
    else if (base >= 60) { faixa = 'B'; produto = 'Rota com desconto'; motivo.unshift('Perfil forte apesar da capacidade declarada'); }
    else if (cap === 'BCD') { faixa = 'C'; produto = 'Direcionamento de Carreira'; }
    else if (base >= 45) { faixa = 'C'; produto = 'Direcionamento de Carreira'; motivo.unshift('Perfil financeiro forte apesar da capacidade declarada'); }
    else { faixa = 'D'; produto = 'Lead fraco'; score -= 10; }
  } else {
    if (base >= 60) { faixa = 'A'; produto = 'Rota'; }
    else if (base >= 45) { faixa = 'B'; produto = 'Rota (confirmar capacidade)'; }
    else if (base >= 25) { faixa = 'C'; produto = 'Direcionamento de Carreira'; }
    else { faixa = 'D'; produto = 'Lead fraco'; }
  }
  if (flags.fraco) {
    motivo.unshift(`Sinal fraco: ${flags.fraco}`);
    if (faixa === 'A') { faixa = 'B'; produto = 'Rota (sinal fraco: confirmar)'; }
  }

  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, faixa, produto, motivo: motivo.join(' | ') };
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  if (req.method === 'GET') return res.status(200).json({ ok: true, service: 'score-rota' });
  if (req.method !== 'POST') return res.status(405).json({ error: 'method' });

  const key = req.headers['x-score-key'] || (req.query && req.query.key);
  if (key !== SECRET) return res.status(401).json({ error: 'unauthorized' });

  let body = req.body;
  if (typeof body === 'string') { try { body = JSON.parse(body); } catch { body = {}; } }
  const d = flatten(body || {});

  const email = pick(d, ['email', 'contact_email']);
  const phone = pick(d, ['phone', 'telefone', 'contact_phone']);
  if (!email && !phone) return res.status(400).json({ error: 'sem email/telefone' });

  const r = calcular(d);
  const payload = { email, phone, score: r.score, faixa: FAIXA_LABEL[r.faixa], produto: r.produto, motivo: r.motivo };

  const dry = req.query && req.query.dry === '1';
  if (!dry) {
    const resp = await fetch(WEBHOOKS[r.faixa], {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    payload.clint_status = resp.status;
  }
  return res.status(200).json(payload);
};

module.exports.calcular = calcular;
