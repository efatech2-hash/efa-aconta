import { createClient } from '@supabase/supabase-js';

const DEFAULT_TARIFS = {
  populaire_mensuel: 1500,
  populaire_annuel: 16500,
  populaire_avance_mensuel: 3000,
  populaire_avance_annuel: 33000,
  pro_mensuel: 6100,
  pro_annuel: 73000,
};

function sanitizeRow(raw: any) {
  const pos = (v: unknown, fb: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n > 0 ? n : fb;
  };
  return {
    populaire_mensuel: pos(raw?.populaire_mensuel, DEFAULT_TARIFS.populaire_mensuel),
    populaire_annuel: pos(raw?.populaire_annuel, DEFAULT_TARIFS.populaire_annuel),
    populaire_avance_mensuel: pos(raw?.populaire_avance_mensuel, DEFAULT_TARIFS.populaire_avance_mensuel),
    populaire_avance_annuel: pos(raw?.populaire_avance_annuel, DEFAULT_TARIFS.populaire_avance_annuel),
    pro_mensuel: pos(raw?.pro_mensuel, DEFAULT_TARIFS.pro_mensuel),
    pro_annuel: pos(raw?.pro_annuel, DEFAULT_TARIFS.pro_annuel),
    updated_at: typeof raw?.updated_at === 'string' ? raw.updated_at : null,
  };
}

export default async function handler(req: any, res: any) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    return res.status(405).json({ success: false, error: 'Method not allowed' });
  }

  const supabaseUrl = (process.env.VITE_SUPABASE_URL || 'https://ebqhujxkliutkkhgsekd.supabase.co').trim();
  const supabaseKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();

  if (!supabaseKey) {
    return res.status(200).json({ success: true, tarifs: DEFAULT_TARIFS, source: 'default' });
  }

  try {
    const supabase = createClient(supabaseUrl, supabaseKey);
    const { data, error } = await supabase
      .from('subscription_tarifs')
      .select(
        'populaire_mensuel, populaire_annuel, populaire_avance_mensuel, populaire_avance_annuel, pro_mensuel, pro_annuel, updated_at'
      )
      .eq('id', 'default')
      .maybeSingle();

    if (error || !data) {
      return res.status(200).json({ success: true, tarifs: DEFAULT_TARIFS, source: 'default' });
    }

    return res.status(200).json({ success: true, tarifs: sanitizeRow(data), source: 'database' });
  } catch {
    return res.status(200).json({ success: true, tarifs: DEFAULT_TARIFS, source: 'default' });
  }
}
