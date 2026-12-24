import { createClient } from '@supabase/supabase-js';

const DEFAULT_TARIFS = {
  populaire_mensuel: 1500,
  populaire_annuel: 16500,
  pro_3mois: 25000,
  pro_6mois: 50000,
  pro_1an: 90000,
};

function sanitizeRow(raw: any) {
  const pos = (v: unknown, fb: number) => {
    const n = Math.round(Number(v));
    return Number.isFinite(n) && n > 0 ? n : fb;
  };
  return {
    populaire_mensuel: pos(raw?.populaire_mensuel, DEFAULT_TARIFS.populaire_mensuel),
    populaire_annuel: pos(raw?.populaire_annuel, DEFAULT_TARIFS.populaire_annuel),
    pro_3mois: pos(raw?.pro_3mois, DEFAULT_TARIFS.pro_3mois),
    pro_6mois: pos(raw?.pro_6mois, DEFAULT_TARIFS.pro_6mois),
    pro_1an: pos(raw?.pro_1an, DEFAULT_TARIFS.pro_1an),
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
      .select('populaire_mensuel, populaire_annuel, pro_3mois, pro_6mois, pro_1an, updated_at')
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
