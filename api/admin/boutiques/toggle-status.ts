import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { createClient } from '@supabase/supabase-js';

function getSupabaseAdminClient() {
  const supabaseUrl = (process.env.VITE_SUPABASE_URL || 'https://ebqhujxkliutkkhgsekd.supabase.co').trim();
  const supabaseKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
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
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-admin-token');

  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  if (!verifyAdminRequest(req)) {
    return res.status(401).json({ success: false, error: 'Accès refusé : authentification Super Admin requise' });
  }

  const supabase = getSupabaseAdminClient();
  if (!supabase) {
    return res.status(500).json({ success: false, error: 'Clé service serveur (SUPABASE_SERVICE_ROLE_KEY) manquante' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const boutiqueId = String(body.boutique_id || '').trim();
    if (!boutiqueId || typeof body.is_active !== 'boolean') {
      return res.status(400).json({ success: false, error: 'boutique_id (texte) et is_active (booléen) requis' });
    }

    const newActive = body.is_active;
    const nowIso = new Date().toISOString();

    const { error: btqErr } = await supabase
      .from('boutiques')
      .update({
        is_active: newActive,
        status: newActive ? 'active' : 'bloque',
        updated_at: nowIso,
      })
      .eq('id', boutiqueId);

    if (btqErr) {
      console.error('[toggle-status] Erreur boutiques:', btqErr.message);
      return res.status(500).json({ success: false, error: 'Erreur mise à jour boutique' });
    }

    // Met à jour patrons.is_active uniquement pour l'ID exact de cette boutique
    await supabase.from('patrons').update({ is_active: newActive }).eq('id', boutiqueId);

    // Journalisation Audit Log (non bloquante si la table n'existe pas encore)
    try {
      await supabase.from('audit_logs').insert([
        {
          id: `aud_sa_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          boutique_id: boutiqueId,
          patron_id: boutiqueId,
          employe_id: null,
          employe_nom: 'Super Admin',
          employe_role: 'super_admin',
          action: newActive ? 'boutique_debloquee' : 'boutique_bloquee',
          details: newActive
            ? `Boutique ${boutiqueId} débloquée par Super Admin`
            : `Boutique ${boutiqueId} bloquée par Super Admin`,
          created_at: nowIso,
        },
      ]);
    } catch {}

    return res.status(200).json({
      success: true,
      boutique_id: boutiqueId,
      is_active: newActive,
      status: newActive ? 'active' : 'bloque',
    });
  } catch (err: any) {
    console.error('[toggle-status] Erreur:', err?.message);
    return res.status(500).json({ success: false, error: 'Erreur serveur interne' });
  }
}
