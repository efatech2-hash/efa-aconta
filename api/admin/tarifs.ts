import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';

const DEFAULT_TARIFS = {
  populaire_mensuel: 1500,
  populaire_annuel: 16500,
  populaire_avance_mensuel: 3000,
  populaire_avance_annuel: 33000,
  pro_mensuel: 6100,
  pro_annuel: 73000,
};

const KEYS = [
  'populaire_mensuel',
  'populaire_annuel',
  'populaire_avance_mensuel',
  'populaire_avance_annuel',
  'pro_mensuel',
  'pro_annuel',
] as const;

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

function getSupabaseAdminClient() {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || 'https://ebqhujxkliutkkhgsekd.supabase.co').trim();
  const supabaseKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  if (!supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

function resolveAdminJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  if (configured) return configured;
  const adminEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim();
  const adminPassword = (process.env.SUPER_ADMIN_PASSWORD || '').trim();
  if (!adminEmail || !adminPassword) return '';
  return crypto.createHmac('sha256', adminPassword).update(`efa_admin_jwt:${adminEmail}`).digest('hex');
}

function verifyAdminRequest(req: any): { ok: boolean; email?: string } {
  const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
  const xAdminToken = typeof req.headers?.['x-admin-token'] === 'string' ? req.headers['x-admin-token'] : '';
  const token = (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : xAdminToken).trim();
  const secret = resolveAdminJwtSecret();
  if (!token || !secret) return { ok: false };
  try {
    const decoded: any = jwt.verify(token, secret);
    if (decoded && decoded.role === 'super_admin') {
      return { ok: true, email: typeof decoded.email === 'string' ? decoded.email : 'super_admin' };
    }
    return { ok: false };
  } catch {
    return { ok: false };
  }
}

function parsePositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Math.round(Number(cleaned));
  return Number.isFinite(n) && n > 0 ? n : null;
}

export default async function handler(req: any, res: any) {
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,PUT,POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');

  if (req.method === 'OPTIONS') return res.status(200).end();

  const auth = verifyAdminRequest(req);
  if (!auth.ok) {
    return res.status(401).json({
      success: false,
      error: 'Accès refusé : seul l’Admin EFA peut modifier les tarifs.',
    });
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return res.status(503).json({
      success: false,
      error: 'SUPABASE_SERVICE_ROLE_KEY non configurée sur le serveur.',
    });
  }

  if (req.method === 'GET') {
    const { data, error } = await supabase
      .from('subscription_tarifs')
      .select(
        'populaire_mensuel, populaire_annuel, populaire_avance_mensuel, populaire_avance_annuel, pro_mensuel, pro_annuel, updated_at'
      )
      .eq('id', 'default')
      .maybeSingle();

    return res.status(200).json({
      success: true,
      tarifs: !error && data ? sanitizeRow(data) : DEFAULT_TARIFS,
    });
  }

  if (req.method === 'PUT' || req.method === 'POST') {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const updates: Record<string, any> = {
      id: 'default',
      updated_at: new Date().toISOString(),
      updated_by: auth.email || 'super_admin',
    };

    for (const key of KEYS) {
      const parsed = parsePositiveInt(body[key]);
      if (parsed === null) {
        return res.status(400).json({
          success: false,
          error: `Tarif invalide pour "${key}". Veuillez saisir un montant positif.`,
        });
      }
      updates[key] = parsed;
    }

    const { data, error } = await supabase
      .from('subscription_tarifs')
      .upsert(updates, { onConflict: 'id' })
      .select(
        'populaire_mensuel, populaire_annuel, populaire_avance_mensuel, populaire_avance_annuel, pro_mensuel, pro_annuel, updated_at'
      )
      .single();

    if (error) {
      return res.status(500).json({
        success: false,
        error: "Erreur lors de l'enregistrement des tarifs en base.",
      });
    }

    return res.status(200).json({
      success: true,
      message: 'Tarifs mis à jour.',
      tarifs: sanitizeRow(data),
    });
  }

  return res.status(405).json({ success: false, error: 'Method not allowed' });
}
