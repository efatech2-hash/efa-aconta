import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';

function getSupabaseAdminClient() {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || 'https://ebqhujxkliutkkhgsekd.supabase.co').trim();
  const supabaseKey = (
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    ''
  ).trim();
  if (!supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

function resolveAdminJwtSecret(): string {
  const configured = (process.env.JWT_SECRET || '').trim();
  if (configured) return configured;
  const adminEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim();
  const adminPassword = (process.env.SUPER_ADMIN_PASSWORD || '').trim();
  if (!adminEmail || !adminPassword) return '';
  return crypto.createHmac('sha256', adminPassword).update(`efa_admin_jwt:${adminEmail}`).digest('hex');
}

function verifyAdminRequest(req: any): boolean {
  const authHeader = typeof req.headers?.authorization === 'string' ? req.headers.authorization : '';
  const xAdminToken = typeof req.headers?.['x-admin-token'] === 'string' ? req.headers['x-admin-token'] : '';
  const token = (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : xAdminToken).trim();
  const secret = resolveAdminJwtSecret();
  if (!token || !secret) return false;
  try {
    const decoded: any = jwt.verify(token, secret);
    return Boolean(decoded && decoded.role === 'super_admin');
  } catch {
    return false;
  }
}

export default async function handler(req: any, res: any) {
  const origin = typeof req.headers?.origin === 'string' ? req.headers.origin : '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });

  if (!verifyAdminRequest(req)) {
    return res.status(401).json({ success: false, error: 'Accès refusé : authentification Super Admin requise' });
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return res.status(500).json({ success: false, error: 'Configuration base de données manquante' });
  }

  try {
    const { data: boutiquesData, error } = await supabase
      .from('boutiques')
      .select('*')
      .order('created_at', { ascending: false });

    if (error) {
      console.error('[API Boutiques] Erreur Supabase:', error.message);
      return res.status(500).json({ success: false, error: 'Erreur lors du chargement des boutiques' });
    }

    const boutiques = (boutiquesData || []).map((b: any) => ({
      id: b.id,
      nom_personne: b.proprietaire || b.nom_patron || 'Patron',
      nom_boutique: b.nom_boutique || 'Ma Boutique',
      pin_code: b.pin_code || '----',
      quartier: b.quartier || '',
      telephone: b.telephone || '',
      whatsapp_number: b.whatsapp_number || b.telephone || '',
      status: b.status || (b.is_active === false ? 'bloque' : 'actif'),
      is_active: b.is_active !== false,
      subscription_end: b.subscription_end || b.subscription_end_date || null,
      subscription_end_date: b.subscription_end_date || b.subscription_end || null,
      referral_code: b.referral_code,
      referred_by: b.referred_by || b.referred_by_code || null,
      has_paid_annuel: Boolean(b.has_paid_annuel),
      plan: b.plan || 'essai',
      last_payment_amount: Number(b.last_payment_amount) || 0,
      created_at: b.created_at,
      source: 'boutiques',
    }));

    const total_boutiques = boutiques.length;
    const actives = boutiques.filter((b: any) => b.is_active && b.status !== 'expire' && b.status !== 'bloque').length;
    const expirees = boutiques.filter((b: any) => b.status === 'expire').length;
    const revenu_total = boutiques.reduce((sum: number, b: any) => sum + (Number(b.last_payment_amount) || 0), 0);

    return res.status(200).json({
      success: true,
      stats: { total_boutiques, actives, expirees, revenu_total },
      boutiques,
    });
  } catch {
    return res.status(500).json({ success: false, error: 'Erreur serveur interne' });
  }
}

