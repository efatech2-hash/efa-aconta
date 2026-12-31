import express, { Request, Response, NextFunction } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';

import crypto from 'crypto';
import { ProductSchema, SaleSchema, EmployeeSchema, AdminActivateBoutiqueSchema } from './src/lib/serverValidation';
import {
  extractClientIp,
  checkSuperAdminLockStatus,
  recordSuperAdminFailedAttempt,
  resetSuperAdminAttempts,
} from './src/lib/superAdminRateLimit';
import {
  getAdmin2faStatus,
  setupAdmin2fa,
  enableAdmin2fa,
  disableAdmin2fa,
  verifyAdmin2faChallenge,
} from './src/lib/superAdmin2fa';

dotenv.config({ path: '.env.local' });
dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const portArgIndex = process.argv.indexOf('--port');
const portFromArg = portArgIndex !== -1 && process.argv[portArgIndex + 1] ? parseInt(process.argv[portArgIndex + 1], 10) : null;
const PORT = portFromArg || 3000;

// SÉCURITÉ FORTERESSE - EN-TÊTES HTTP SÉCURISÉS (Compatibles iframe AI Studio & PWA)
app.use((_req: Request, res: Response, next: NextFunction) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  // Ne pas définir X-Frame-Options: SAMEORIGIN car l'applet s'exécute dans l'iFrame AI Studio
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(self), microphone=(self), geolocation=()');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self' https: data: blob:; script-src 'self' 'unsafe-inline' 'unsafe-eval' https:; style-src 'self' 'unsafe-inline' https:; img-src 'self' data: blob: https:; connect-src 'self' https: wss: ws:; font-src 'self' https: data:; frame-ancestors 'self' https://*.google.com https://*.run.app https:;"
  );
  next();
});

// Limitation de taille des payloads JSON contre les attaques DoS
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: true, limit: '2mb' }));

// Supabase client pour le backend (Zéro clé en clair dans le code)
const supabaseUrl = (process.env.VITE_SUPABASE_URL || 'https://ebqhujxkliutkkhgsekd.supabase.co').trim();
const resolvedSupabaseKey = (
  process.env.SUPABASE_SERVICE_ROLE_KEY ||
  process.env.VITE_SUPABASE_ANON_KEY ||
  process.env.SUPABASE_ANON_KEY ||
  ''
).trim();
if (!resolvedSupabaseKey) {
  console.warn("⚠️ [Security] VITE_SUPABASE_ANON_KEY manquante dans l'environnement local (mode serveur local hors-ligne).");
}
const supabase = createClient(
  supabaseUrl,
  resolvedSupabaseKey || 'dummy_supabase_anon_key_for_offline_and_scripts'
);

// ==============================================================================
// RATE LIMITING ANTI-BRUTE FORCE (SLIDING WINDOW)
// ==============================================================================
interface RateLimitRecord {
  count: number;
  resetAt: number;
}
const rateLimitMaps = new Map<string, Map<string, RateLimitRecord>>();

function createRateLimiter(bucketName: string, maxRequests: number, windowMs: number) {
  if (!rateLimitMaps.has(bucketName)) {
    rateLimitMaps.set(bucketName, new Map());
  }
  const bucket = rateLimitMaps.get(bucketName)!;

  return (req: Request, res: Response, next: NextFunction) => {
    const ip = (req.headers['x-forwarded-for'] as string)?.split(',')[0]?.trim() || req.socket.remoteAddress || '127.0.0.1';
    const now = Date.now();
    const record = bucket.get(ip);

    if (!record || now > record.resetAt) {
      bucket.set(ip, { count: 1, resetAt: now + windowMs });
      return next();
    }

    if (record.count >= maxRequests) {
      const retryAfterSec = Math.ceil((record.resetAt - now) / 1000);
      res.setHeader('Retry-After', retryAfterSec.toString());
      return res.status(429).json({
        error: 'TOO_MANY_REQUESTS',
        message: `Limite de requêtes atteinte. Veuillez patienter ${retryAfterSec} secondes.`,
      });
    }

    record.count++;
    return next();
  };
}

const generalApiLimiter = createRateLimiter('api_general', 120, 60 * 1000); // 120 req / min

// Appliquer le limiteur général sur toutes les requêtes API
app.use('/api', generalApiLimiter);

// ==============================================================================
// 1. DÉFINITION DES PLANS & LIMITES STRICTES
// ==============================================================================
export interface PlanConfig {
  name: string;
  maxArticles: number;
  maxEmployes: number;
  maxAppareils: number;
  maxBoutiques: number;
  hasVocal: boolean;
  hasOfficialInvoice: boolean;
  hasPrioritySupport: boolean;
  hasAdvancedExport: boolean;
  features: {
    voix_efa: boolean;
    micro_vocal: boolean;
    benefice_caisse: boolean;
    recu_whatsapp: boolean;
    facture_officielle_pdf: boolean;
    export_comptable_avance: boolean;
    support_whatsapp_prioritaire: boolean;
    historique_illimite: boolean;
    sauvegarde_cloud_auto: boolean;
  };
}

export const BACKEND_PLANS: Record<string, PlanConfig> = {
  trial: {
    name: 'Essai Gratuit 21 Jours',
    maxArticles: 7,
    maxEmployes: 1,
    maxAppareils: 1,
    maxBoutiques: 1,
    hasVocal: false,
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
    features: {
      voix_efa: false,
      micro_vocal: false,
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: false,
      export_comptable_avance: false,
      support_whatsapp_prioritaire: false,
      historique_illimite: false,
      sauvegarde_cloud_auto: true,
    },
  },
  free: {
    name: 'Gratuit Limité',
    maxArticles: 7,
    maxEmployes: 1,
    maxAppareils: 1,
    maxBoutiques: 1,
    hasVocal: false,
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
    features: {
      voix_efa: false,
      micro_vocal: false,
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: false,
      export_comptable_avance: false,
      support_whatsapp_prioritaire: false,
      historique_illimite: false,
      sauvegarde_cloud_auto: false,
    },
  },
  populaire: {
    name: 'Offre Populaire (1 500 F/mois)',
    maxArticles: 150, // max 150 articles
    maxEmployes: 5, // max 5 employés PIN
    maxAppareils: 5, // max 5 appareils connectés
    maxBoutiques: 1, // 1 seule boutique
    hasVocal: false, // BLOCK micro vocal actif
    hasOfficialInvoice: false, // Facture officielle PDF bloquée (réservée Pro)
    hasPrioritySupport: false,
    hasAdvancedExport: false,
    features: {
      voix_efa: true,
      micro_vocal: false, // BLOQUÉ
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: false, // BLOQUÉ
      export_comptable_avance: false, // BLOQUÉ
      support_whatsapp_prioritaire: false,
      historique_illimite: false,
      sauvegarde_cloud_auto: true,
    },
  },
  populaire_avance: {
    name: 'Offre Populaire Avancé (3 000 F/mois)',
    maxArticles: 400, // max 400 articles au total sur l'ensemble des boutiques
    maxEmployes: 7, // max 7 employés PIN au total
    maxAppareils: 6, // max 6 appareils connectés
    maxBoutiques: 2, // max 2 boutiques distinctes
    hasVocal: false, // BLOCK micro vocal actif (réservé Pro Premium)
    hasOfficialInvoice: false, // Facture officielle PDF bloquée (réservée Pro)
    hasPrioritySupport: false,
    hasAdvancedExport: false,
    features: {
      voix_efa: true,
      micro_vocal: false, // BLOQUÉ (Pro uniquement)
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: false, // BLOQUÉ
      export_comptable_avance: false, // BLOQUÉ
      support_whatsapp_prioritaire: false,
      historique_illimite: false,
      sauvegarde_cloud_auto: true,
    },
  },
  pro: {
    name: 'Boutique Pro Premium (6 100 F/mois - 73 000 F/an)',
    maxArticles: 1000, // max 1 000 articles au total sur l'ensemble des boutiques
    maxEmployes: 15, // max 15 employés PIN au total
    maxAppareils: 10, // max 10 appareils connectés
    maxBoutiques: 4, // max 4 boutiques distinctes
    hasVocal: true, // ALLOW Voix EFA + micro vocal
    hasOfficialInvoice: true, // ALLOW reçu + facture officielle PDF
    hasPrioritySupport: true,
    hasAdvancedExport: true, // ALLOW export comptable avancé
    features: {
      voix_efa: true,
      micro_vocal: true, // DÉBLOQUÉ
      benefice_caisse: true,
      recu_whatsapp: true,
      facture_officielle_pdf: true, // DÉBLOQUÉ
      export_comptable_avance: true, // DÉBLOQUÉ
      support_whatsapp_prioritaire: true,
      historique_illimite: true,
      sauvegarde_cloud_auto: true,
    },
  },
  expired: {
    name: 'Essai Expiré',
    maxArticles: 0,
    maxEmployes: 0,
    maxAppareils: 0,
    maxBoutiques: 0,
    hasVocal: false,
    hasOfficialInvoice: false,
    hasPrioritySupport: false,
    hasAdvancedExport: false,
    features: {
      voix_efa: false,
      micro_vocal: false,
      benefice_caisse: false,
      recu_whatsapp: false,
      facture_officielle_pdf: false,
      export_comptable_avance: false,
      support_whatsapp_prioritaire: false,
      historique_illimite: false,
      sauvegarde_cloud_auto: false,
    },
  },
};

// Mémoire cache des appareils connectés
const activeDevicesMap = new Map<string, Set<string>>();

function normalizeBackendPlan(rawPlan?: string | null): 'trial' | 'free' | 'populaire' | 'populaire_avance' | 'pro' | 'expired' {
  const s = (rawPlan || '').toLowerCase().trim();
  if (s === 'expired') return 'expired';
  if (s.includes('populaire_avance') || s.includes('avance') || s.includes('avancé') || s.includes('33000')) {
    return 'populaire_avance';
  }
  if (s.includes('populaire') || s.includes('16500') || s.includes('prolonge')) return 'populaire';
  if (s === 'pro' || s.startsWith('pro_') || (s.includes('pro') && !s.includes('prolonge'))) return 'pro';
  if (s === 'free') return 'free';
  return 'trial';
}

// Helper pour récupérer le statut d'abonnement actif d'un patron
async function getPatronSubscription(patronId: string) {
  try {
    const [{ data: patron }, { data: boutique }] = await Promise.all([
      supabase
        .from('patrons')
        .select('subscription_status, current_plan, plan, forfait, subscription_end_date, trial_end_date, fin_abonnement')
        .eq('id', patronId)
        .maybeSingle(),
      supabase
        .from('boutiques')
        .select('plan, subscription_end_date, subscription_end')
        .eq('id', patronId)
        .maybeSingle(),
    ]);

    if (patron || boutique) {
      let plan = normalizeBackendPlan(
        boutique?.plan || patron?.plan || patron?.forfait || patron?.current_plan || patron?.subscription_status
      );
      const endDate =
        boutique?.subscription_end_date ||
        boutique?.subscription_end ||
        patron?.subscription_end_date ||
        patron?.fin_abonnement ||
        patron?.trial_end_date;
      if (endDate && new Date(endDate) < new Date() && plan !== 'free') {
        plan = 'expired';
      }
      return { plan, endDate, config: BACKEND_PLANS[plan] || BACKEND_PLANS.trial };
    }
  } catch (err) {
    console.warn('[Backend] Erreur lecture patron:', err);
  }
  return { plan: 'trial', endDate: null, config: BACKEND_PLANS.trial };
}

// ==============================================================================
// 2. MIDDLEWARE CHECK SUBSCRIPTION (ENFORCEMENT STRICT)
// ==============================================================================
export function checkSubscription(
  action: 'create_article' | 'create_vendeur' | 'login_device' | 'create_boutique' | 'use_feature',
  featureKey?: string
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const patronId = (req.body?.patron_id || req.headers['x-patron-id'] || req.query?.patron_id) as string;

    if (!patronId) {
      // Si pas de patronId dans la requête, autoriser pour compatibilité tout en avertissant
      return next();
    }

    const { plan, config } = await getPatronSubscription(patronId);

    if (plan === 'expired') {
      return res.status(403).json({
        error: 'SUBSCRIPTION_EXPIRED',
        message: "Votre période d'abonnement a expiré. Veuillez choisir un forfait pour continuer.",
        plan,
      });
    }

    try {
      if (action === 'create_article') {
        const { count, error } = await supabase
          .from('produits')
          .select('*', { count: 'exact', head: true })
          .eq('patron_id', patronId);

        const currentCount = error ? (req.body?.current_count || 0) : (count || 0);
        if (currentCount >= config.maxArticles) {
          const msg =
            plan === 'populaire'
              ? `Tu as atteint la limite de 150 articles de l'abonnement Populaire. Passe à Populaire Avancé (400 articles) ou Pro Premium (1 000 articles).`
              : plan === 'populaire_avance'
              ? `Tu as atteint la limite de 400 articles au total de l'abonnement Populaire Avancé. Passe en Pro Premium pour aller jusqu'à 1 000 articles.`
              : plan === 'pro'
              ? `Tu as atteint la limite de 1 000 articles au total de l'abonnement Boutique Pro Premium.`
              : `Limite atteinte - Essai gratuit = 7 articles max. Passez à Populaire pour 150 articles.`;
          return res.status(403).json({
            error: 'LIMIT_ARTICLES_REACHED',
            message: msg,
            plan,
            limit: config.maxArticles,
            current: currentCount,
            upgradePlan: plan === 'populaire' ? 'populaire_avance' : 'pro',
          });
        }
      } else if (action === 'create_vendeur') {
        const { count, error } = await supabase
          .from('employes')
          .select('*', { count: 'exact', head: true })
          .eq('patron_id', patronId)
          .neq('status', 'deleted');

        const currentCount = error ? (req.body?.current_count || 0) : (count || 0);
        if (currentCount >= config.maxEmployes) {
          const msg =
            plan === 'populaire'
              ? `Tu as atteint la limite de 5 employés de l'abonnement Populaire. Passe à Populaire Avancé (7 employés) ou Pro Premium (15 employés).`
              : plan === 'populaire_avance'
              ? `Tu as atteint la limite de 7 employés au total de l'abonnement Populaire Avancé. Passe en Pro Premium pour aller jusqu'à 15 employés.`
              : plan === 'pro'
              ? `Tu as atteint la limite de 15 employés de l'abonnement Boutique Pro Premium.`
              : `1 employé max en essai gratuit. Passez à Populaire (5 employés), Populaire Avancé (7 employés) ou Boutique Pro Premium (15 employés).`;
          return res.status(403).json({
            error: 'LIMIT_EMPLOYEES_REACHED',
            message: msg,
            plan,
            limit: config.maxEmployes,
            current: currentCount,
            upgradePlan: plan === 'populaire' ? 'populaire_avance' : 'pro',
          });
        }
      } else if (action === 'create_boutique') {
        const currentCount = req.body?.current_count || 1;
        if (currentCount >= config.maxBoutiques) {
          const msg =
            plan === 'populaire_avance'
              ? `Limite de 2 boutiques atteinte avec Populaire Avancé. Passez à Boutique Pro Premium pour gérer jusqu'à 4 boutiques distinctes.`
              : plan === 'pro'
              ? `Limite maximale de 4 boutiques distinctes atteinte pour Boutique Pro Premium.`
              : `Le multi-boutique est réservé à Populaire Avancé (2 boutiques) et Boutique Pro Premium (4 boutiques).`;
          return res.status(403).json({
            error: 'LIMIT_BOUTIQUES_REACHED',
            message: msg,
            plan,
            limit: config.maxBoutiques,
            current: currentCount,
            upgradePlan: plan === 'populaire' ? 'populaire_avance' : 'pro',
          });
        }
      } else if (action === 'login_device') {
        const deviceId = (req.body?.device_id || req.headers['x-device-id']) as string;
        if (deviceId) {
          let devices = activeDevicesMap.get(patronId);
          if (!devices) {
            devices = new Set<string>();
            activeDevicesMap.set(patronId, devices);
          }
          if (!devices.has(deviceId) && devices.size >= config.maxAppareils) {
            const msg =
              plan === 'populaire'
                ? `Tu as atteint la limite de 5 appareils connectés de l'abonnement Populaire.`
                : plan === 'populaire_avance'
                ? `Tu as atteint la limite de 6 appareils connectés de l'abonnement Populaire Avancé.`
                : plan === 'pro'
                ? `Tu as atteint la limite de 10 appareils connectés de l'abonnement Boutique Pro Premium.`
                : `Limite de ${config.maxAppareils} appareil atteinte en essai gratuit.`;
            return res.status(403).json({
              error: 'LIMIT_DEVICES_REACHED',
              message: msg,
              plan,
              limit: config.maxAppareils,
              current: devices.size,
              upgradePlan: plan === 'populaire' ? 'populaire_avance' : 'pro',
            });
          }
          devices.add(deviceId);
        }
      } else if (action === 'use_feature' && featureKey) {
        const isAllowed = (config.features as any)?.[featureKey];
        if (!isAllowed) {
          return res.status(403).json({
            error: 'FEATURE_LOCKED',
            message: `La fonctionnalité "${featureKey}" est réservée à l'offre Boutique Pro.`,
            plan,
            upgradePlan: 'pro',
          });
        }
      }
    } catch (err) {
      console.warn('[checkSubscription] Erreur de vérification:', err);
    }

    return next();
  };
}

// ==============================================================================
// 3. ROUTES API SUBSCRIPTIONS & ENFORCEMENT
// ==============================================================================

// Vérification dynamique pour le frontend
app.post('/api/subscriptions/check', async (req: Request, res: Response) => {
  const { patron_id, action, feature, current_count } = req.body || {};
  if (!patron_id) {
    return res.json({ allowed: true });
  }

  const { plan, config } = await getPatronSubscription(patron_id);

  if (action === 'create_article') {
    let realCount = Math.max(0, Number(current_count) || 0);
    try {
      const { count, error } = await supabase
        .from('produits')
        .select('*', { count: 'exact', head: true })
        .eq('patron_id', patron_id)
        .neq('status', 'deleted');
      if (!error && typeof count === 'number') {
        realCount = Math.max(realCount, count);
      }
    } catch {}
    const isAllowed = plan !== 'expired' && realCount < config.maxArticles;
    const msg = isAllowed
      ? 'OK'
      : plan === 'populaire'
      ? `Tu as atteint la limite de 150 articles de l'abonnement Populaire. Passe à Populaire Avancé (400 articles) ou Pro Premium (1 000 articles).`
      : plan === 'populaire_avance'
      ? `Tu as atteint la limite de 400 articles au total de l'abonnement Populaire Avancé. Passe en Pro Premium pour aller jusqu'à 1 000 articles.`
      : plan === 'pro'
      ? `Tu as atteint la limite de 1 000 articles au total de l'abonnement Boutique Pro Premium.`
      : `Limite atteinte - Essai gratuit = 7 articles max. Passez à Populaire pour 150 articles.`;
    return res.json({
      allowed: isAllowed,
      plan,
      limit: config.maxArticles,
      current: realCount,
      message: msg,
    });
  }

  if (action === 'create_vendeur') {
    let realCount = Math.max(0, Number(current_count) || 0);
    try {
      const { count, error } = await supabase
        .from('employes')
        .select('*', { count: 'exact', head: true })
        .eq('patron_id', patron_id)
        .neq('status', 'deleted');
      if (!error && typeof count === 'number') {
        realCount = Math.max(realCount, count);
      }
    } catch {}
    const isAllowed = plan !== 'expired' && realCount < config.maxEmployes;
    const msg = isAllowed
      ? 'OK'
      : plan === 'populaire'
      ? `Tu as atteint la limite de 5 employés de l'abonnement Populaire. Passe à Populaire Avancé (7 employés) ou Pro Premium (15 employés).`
      : plan === 'populaire_avance'
      ? `Tu as atteint la limite de 7 employés au total de l'abonnement Populaire Avancé. Passe en Pro Premium pour aller jusqu'à 15 employés.`
      : plan === 'pro'
      ? `Tu as atteint la limite de 15 employés de l'abonnement Boutique Pro Premium.`
      : `1 employé max en essai gratuit. Passez à Populaire (5 employés), Populaire Avancé (7 employés) ou Boutique Pro Premium (15 employés).`;
    return res.json({
      allowed: isAllowed,
      plan,
      limit: config.maxEmployes,
      current: realCount,
      message: msg,
    });
  }

  if (action === 'login_device') {
    const safeCount = Math.max(0, Number(current_count) || 0);
    const isAllowed = plan !== 'expired' && safeCount < config.maxAppareils;
    const msg = isAllowed
      ? 'OK'
      : plan === 'populaire'
      ? `Tu as atteint la limite de 5 appareils connectés de l'abonnement Populaire.`
      : plan === 'populaire_avance'
      ? `Tu as atteint la limite de 6 appareils connectés de l'abonnement Populaire Avancé.`
      : plan === 'pro'
      ? `Tu as atteint la limite de 10 appareils connectés de l'abonnement Boutique Pro Premium.`
      : `Limite de ${config.maxAppareils} appareil atteinte en essai gratuit.`;
    return res.json({
      allowed: isAllowed,
      plan,
      limit: config.maxAppareils,
      message: msg,
    });
  }

  if (action === 'create_boutique') {
    const isAllowed = (current_count || 0) < config.maxBoutiques;
    const msg = isAllowed
      ? 'OK'
      : plan === 'populaire_avance'
      ? `Limite de 2 boutiques atteinte avec Populaire Avancé. Passez à Boutique Pro Premium (jusqu'à 4 boutiques).`
      : plan === 'pro'
      ? `Limite maximale de 4 boutiques atteinte pour Boutique Pro Premium.`
      : `Multi-boutique réservé à Populaire Avancé (2 boutiques) et Boutique Pro Premium (4 boutiques).`;
    return res.json({
      allowed: isAllowed,
      plan,
      limit: config.maxBoutiques,
      message: msg,
    });
  }

  if (action === 'use_feature' && feature) {
    const isAllowed = Boolean((config.features as any)?.[feature]);
    return res.json({
      allowed: isAllowed,
      plan,
      feature,
      message: isAllowed ? 'OK' : `Fonctionnalité réservée à l'offre Boutique Pro.`,
    });
  }

  return res.json({ allowed: true, plan });
});

// Récupération de l'état complet de l'abonnement
app.get('/api/subscriptions/:patronId', async (req: Request, res: Response) => {
  const { patronId } = req.params;
  const { plan, endDate, config } = await getPatronSubscription(patronId);

  let articlesCount = 0;
  let employesCount = 0;

  try {
    const [pRes, eRes] = await Promise.all([
      supabase.from('produits').select('*', { count: 'exact', head: true }).eq('patron_id', patronId),
      supabase.from('employes').select('*', { count: 'exact', head: true }).eq('patron_id', patronId).neq('status', 'deleted'),
    ]);
    articlesCount = pRes.count || 0;
    employesCount = eRes.count || 0;
  } catch (e) {
    // ignore
  }

  const devices = activeDevicesMap.get(patronId);
  const devicesCount = devices ? devices.size : 1;

  res.json({
    patron_id: patronId,
    plan,
    plan_name: config.name,
    expires_at: endDate,
    limits: {
      limit_articles: config.maxArticles,
      limit_vendeurs: config.maxEmployes,
      limit_appareils: config.maxAppareils,
      limit_boutiques: config.maxBoutiques,
    },
    usage: {
      articles: articlesCount,
      vendeurs: employesCount,
      appareils: devicesCount,
      boutiques: 1,
    },
    features: config.features,
  });
});

// Création d'article avec validation backend
app.post('/api/articles', checkSubscription('create_article'), async (req: Request, res: Response) => {
  const article = req.body;
  if (!article || !article.nom || !article.patron_id) {
    return res.status(400).json({ error: 'Article invalide' });
  }

  try {
    const { data, error } = await supabase.from('produits').upsert(article).select().maybeSingle();
    if (error) throw error;
    return res.status(201).json({ success: true, article: data || article });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Erreur sauvegarde article' });
  }
});

// Création d'employé avec validation backend
app.post('/api/vendeurs', checkSubscription('create_vendeur'), async (req: Request, res: Response) => {
  const vendeur = req.body;
  if (!vendeur || !vendeur.nom || !vendeur.patron_id) {
    return res.status(400).json({ error: 'Vendeur invalide' });
  }

  try {
    const { data, error } = await supabase.from('employes').upsert(vendeur).select().maybeSingle();
    if (error) throw error;
    return res.status(201).json({ success: true, vendeur: data || vendeur });
  } catch (err: any) {
    return res.status(500).json({ error: err.message || 'Erreur sauvegarde vendeur' });
  }
});

// Enregistrement d'appareil avec validation backend
app.post('/api/appareils/login', checkSubscription('login_device'), (req: Request, res: Response) => {
  const { patron_id, device_id } = req.body;
  return res.json({ success: true, patron_id, device_id, message: 'Appareil autorisé' });
});

// Création de boutique avec validation backend
app.post('/api/boutiques', checkSubscription('create_boutique'), async (req: Request, res: Response) => {
  const boutique = req.body;
  return res.status(201).json({ success: true, boutique, message: 'Boutique créée avec succès' });
});

// ==============================================================================
// 4. WEBHOOK PAIEMENT AUTO (AUTHENTIFIÉ PAR SECRET SERVEUR)
// ==============================================================================
app.post('/api/webhooks/paiement', async (req: Request, res: Response) => {
  const expectedWebhookSecret = (process.env.PAYMENT_WEBHOOK_SECRET || '').trim();
  if (!expectedWebhookSecret) {
    console.error('[SECURITY ALERT] PAYMENT_WEBHOOK_SECRET non configuré.');
    return res.status(503).json({
      error: 'WEBHOOK_NOT_CONFIGURED',
      message: 'Service webhook paiement non configuré.',
    });
  }

  const authHeader = typeof req.headers['authorization'] === 'string' ? req.headers['authorization'] : '';
  const providedSecret = (
    (req.headers['x-webhook-secret'] as string) ||
    (authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '')
  ).trim();

  if (!safeStringCompare(providedSecret, expectedWebhookSecret)) {
    return res.status(401).json({
      error: 'UNAUTHORIZED_WEBHOOK',
      message: 'Signature webhook invalide ou manquante.',
    });
  }

  const {
    patron_id,
    plan,
    billing_cycle = 'mensuel',
    transaction_id,
    montant,
    moyen_paiement = 'Mobile Money',
  } = req.body || {};

  if (
    !patron_id ||
    typeof patron_id !== 'string' ||
    !plan ||
    (plan !== 'populaire' && plan !== 'populaire_avance' && plan !== 'pro')
  ) {
    return res.status(400).json({
      error: 'INVALID_PAYLOAD',
      message: 'patron_id et plan (populaire, populaire_avance ou pro) requis.',
    });
  }

  if (montant !== undefined && (typeof montant !== 'number' || !Number.isFinite(montant) || montant < 0)) {
    return res.status(400).json({
      error: 'INVALID_AMOUNT',
      message: 'Montant de paiement invalide.',
    });
  }

  const daysToAdd = billing_cycle === 'annuel' ? 365 : 30;
  const now = new Date();
  const expiresDate = new Date(now.getTime() + daysToAdd * 24 * 60 * 60 * 1000);
  const expiresAt = expiresDate.toISOString();

  const config = BACKEND_PLANS[plan];

  try {
    // 1. Mise à jour Patron
    await supabase
      .from('patrons')
      .update({
        subscription_status: plan,
        current_plan: plan,
        subscription_end_date: expiresAt,
      })
      .eq('id', patron_id);

    // 2. Mise à jour ou insertion dans abonnements
    await supabase
      .from('abonnements')
      .upsert(
        {
          entreprise_id: patron_id,
          statut: 'actif',
          plan,
          expire_le: expiresAt,
        },
        { onConflict: 'entreprise_id' }
      );

    // 3. Mise à jour de tous les employés du patron
    await supabase
      .from('employes')
      .update({ subscription_status: plan })
      .eq('patron_id', patron_id);

    // 4. Log dans historique_actions
    const defaultAmt =
      plan === 'populaire'
        ? billing_cycle === 'annuel'
          ? 16500
          : 1500
        : plan === 'populaire_avance'
        ? billing_cycle === 'annuel'
          ? 33000
          : 3000
        : billing_cycle === 'annuel'
        ? 73000
        : 6100;
    await supabase.from('historique_actions').insert({
      id: `hist_pay_${Date.now()}`,
      patron_id,
      action_type: 'abonnement_paiement',
      description: `Paiement ${montant || defaultAmt} F (${moyen_paiement}) validé. Forfait ${config.name} activé jusqu'au ${expiresDate.toLocaleDateString('fr-FR')}. Ref: ${transaction_id || 'AUTO'}`,
      montant: montant || defaultAmt,
      created_at: now.toISOString(),
    });

    console.log(`[WEBHOOK PAIEMENT] ✅ Forfait ${plan.toUpperCase()} activé pour patron ${patron_id}`);

    return res.json({
      success: true,
      plan,
      plan_name: config.name,
      expires_at: expiresAt,
      limits: {
        limit_articles: config.maxArticles,
        limit_vendeurs: config.maxEmployes,
        limit_appareils: config.maxAppareils,
        limit_boutiques: config.maxBoutiques,
      },
      message: `Abonnement ${config.name} activé avec succès !`,
    });
  } catch (err: any) {
    console.error('[WEBHOOK PAIEMENT] ❌ Erreur:', err);
    return res.status(500).json({ error: 'DATABASE_ERROR', message: err.message });
  }
});

// ==============================================================================
// 4.5. ENDPOINTS MODE SUPER ADMIN SÉPARÉ ET SÉCURISÉ
// ==============================================================================
// ==============================================================================
// 4.5. ENDPOINTS MODE SUPER ADMIN SÉPARÉ ET SÉCURISÉ (FORTERESSE)
// ==============================================================================
interface AdminSessionInfo {
  token: string;
  email: string;
  createdAt: number;
  expiresAt: number;
}
const adminSessions = new Map<string, AdminSessionInfo>();
const pending2faSessions = new Map<string, AdminSessionInfo>();

function safeStringCompare(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a.trim());
  const bufB = Buffer.from(b.trim());
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

// Middleware d'authentification pour les routes administratives
function requireAdminAuth(req: Request, res: Response, next: NextFunction) {
  const authHeader = req.headers['authorization'];
  const token = (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : (req.headers['x-admin-token'] as string))?.trim();

  if (!token) {
    return res.status(401).json({ success: false, error: 'Accès refusé : token Super Admin manquant' });
  }

  const session = adminSessions.get(token);
  if (!session || Date.now() > session.expiresAt) {
    if (session) adminSessions.delete(token);
    return res.status(401).json({ success: false, error: 'Session Super Admin invalide ou expirée' });
  }

  return next();
}

// Connexion Super Admin avec limitation anti-bruteforce 3 tentatives -> blocage 5 min
app.post('/api/admin/login', async (req: Request, res: Response) => {
  try {
    const { email, password } = req.body || {};
    const expectedEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
    const expectedPassword = process.env.SUPER_ADMIN_PASSWORD || '';

    const cleanEmail = typeof email === 'string' ? email.trim().toLowerCase() : '';
    const passwordStr = typeof password === 'string' ? password : '';

    if (!cleanEmail || !passwordStr) {
      return res.status(400).json({ success: false, error: 'Email et mot de passe requis' });
    }

    if (!expectedEmail || !expectedPassword) {
      console.error('[SECURITY ALERT] Variables SUPER_ADMIN_EMAIL ou SUPER_ADMIN_PASSWORD non configurées !');
      return res.status(500).json({ success: false, error: 'Configuration serveur incomplète' });
    }

    const clientIp = extractClientIp(req);

    // 1. Vérifier d'abord si locked_until > now() pour cet email OU cette IP (fail-open si erreur technique)
    try {
      const lockCheck = await checkSuperAdminLockStatus(cleanEmail, clientIp);
      if (lockCheck.locked) {
        res.setHeader('Retry-After', String(lockCheck.remainingSeconds));
        return res.status(429).json({
          success: false,
          locked: true,
          lockedUntil: lockCheck.lockedUntil,
          remainingSeconds: lockCheck.remainingSeconds,
          remainingMinutes: lockCheck.remainingMinutes,
          error: lockCheck.message,
        });
      }
    } catch (lockErr: any) {
      console.error('[Server Admin Login] Échec vérification blocage (poursuite du login):', lockErr?.message || lockErr);
    }

    const isEmailMatch = safeStringCompare(cleanEmail, expectedEmail);
    const isPassMatch = safeStringCompare(passwordStr, expectedPassword);

    if (isEmailMatch && isPassMatch) {
      try {
        await resetSuperAdminAttempts(cleanEmail, clientIp);
      } catch (resetErr: any) {
        console.error('[Server Admin Login] Erreur réinitialisation compteur:', resetErr?.message || resetErr);
      }

      try {
        const twoFaStatus = await getAdmin2faStatus(expectedEmail);
        if (twoFaStatus.enabled) {
          const tempToken = 'admin_2fa_' + crypto.randomBytes(24).toString('hex');
          const now = Date.now();
          pending2faSessions.set(tempToken, {
            token: tempToken,
            email: expectedEmail,
            createdAt: now,
            expiresAt: now + 5 * 60 * 1000,
          });
          return res.json({
            success: true,
            requires2FA: true,
            tempToken,
          });
        }
      } catch (twoFaErr: any) {
        console.error('[Server Admin Login] Erreur vérification statut 2FA:', twoFaErr?.message || twoFaErr);
      }

      // Génération d'un token aléatoire cryptographiquement fort (256 bits)
      const token = 'admin_sec_' + crypto.randomBytes(32).toString('hex');
      const now = Date.now();
      adminSessions.set(token, {
        token,
        email: expectedEmail,
        createdAt: now,
        expiresAt: now + 8 * 60 * 60 * 1000, // Valide 8 heures
      });

      return res.json({
        success: true,
        requires2FA: false,
        token,
        email: expectedEmail,
        whatsappNumber: process.env.WHATSAPP_NUMBER || '22896100972',
      });
    }

    try {
      const failRes = await recordSuperAdminFailedAttempt(cleanEmail, clientIp);
      if (failRes.locked) {
        res.setHeader('Retry-After', String(failRes.remainingSeconds));
        return res.status(429).json({
          success: false,
          locked: true,
          lockedUntil: failRes.lockedUntil,
          remainingSeconds: failRes.remainingSeconds,
          remainingMinutes: failRes.remainingMinutes,
          attemptsLeft: 0,
          error: failRes.message,
        });
      }

      return res.status(401).json({
        success: false,
        locked: false,
        attemptsLeft: failRes.attemptsLeft,
        error: failRes.message,
      });
    } catch (recordErr: any) {
      console.error('[Server Admin Login] Erreur enregistrement tentative:', recordErr?.message || recordErr);
      return res.status(401).json({
        success: false,
        locked: false,
        error: 'Email ou mot de passe incorrect. Accès refusé.',
      });
    }
  } catch (err: any) {
    console.error('[Server Admin Login] Erreur critique:', err?.message || err);
    return res.status(500).json({
      success: false,
      error: 'Erreur interne lors de la connexion Super Admin.',
    });
  }
});

app.post('/api/admin/verify', (req: Request, res: Response) => {
  const { token } = req.body || {};
  if (token && adminSessions.has(token)) {
    const session = adminSessions.get(token)!;
    if (Date.now() < session.expiresAt) {
      return res.json({ success: true, email: process.env.SUPER_ADMIN_EMAIL });
    }
    adminSessions.delete(token);
  }
  return res.status(401).json({ success: false, error: 'Session invalide ou expirée' });
});

app.post('/api/admin/logout', (req: Request, res: Response) => {
  const { token } = req.body || {};
  if (token) adminSessions.delete(token);
  return res.json({ success: true });
});

// Tarifs d'abonnement officiels (lecture publique, écriture Super Admin uniquement)
const DEFAULT_SERVER_TARIFS = {
  populaire_mensuel: 1500,
  populaire_annuel: 16500,
  populaire_avance_mensuel: 3000,
  populaire_avance_annuel: 33000,
  pro_mensuel: 6100,
  pro_annuel: 73000,
};
let memoryServerTarifs = { ...DEFAULT_SERVER_TARIFS, updated_at: new Date().toISOString() };

const SERVER_TARIF_SELECT =
  'populaire_mensuel, populaire_annuel, populaire_avance_mensuel, populaire_avance_annuel, pro_mensuel, pro_annuel, updated_at';

function parsePositiveTarifInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const cleaned = String(raw).trim().replace(/\s+/g, '').replace(',', '.');
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const n = Math.round(Number(cleaned));
  return Number.isFinite(n) && n > 0 ? n : null;
}

app.get('/api/tarifs', async (_req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const { data, error } = await supabase
      .from('subscription_tarifs')
      .select(SERVER_TARIF_SELECT)
      .eq('id', 'default')
      .maybeSingle();
    if (!error && data) {
      memoryServerTarifs = {
        populaire_mensuel: parsePositiveTarifInt((data as any).populaire_mensuel) ?? memoryServerTarifs.populaire_mensuel,
        populaire_annuel: parsePositiveTarifInt((data as any).populaire_annuel) ?? memoryServerTarifs.populaire_annuel,
        populaire_avance_mensuel:
          parsePositiveTarifInt((data as any).populaire_avance_mensuel) ?? memoryServerTarifs.populaire_avance_mensuel,
        populaire_avance_annuel:
          parsePositiveTarifInt((data as any).populaire_avance_annuel) ?? memoryServerTarifs.populaire_avance_annuel,
        pro_mensuel: parsePositiveTarifInt((data as any).pro_mensuel) ?? memoryServerTarifs.pro_mensuel,
        pro_annuel: parsePositiveTarifInt((data as any).pro_annuel) ?? memoryServerTarifs.pro_annuel,
        updated_at: (data as any).updated_at || memoryServerTarifs.updated_at,
      };
      return res.json({ success: true, tarifs: memoryServerTarifs, source: 'database' });
    }
  } catch {}
  return res.json({ success: true, tarifs: memoryServerTarifs, source: 'memory' });
});

app.get('/api/admin/tarifs', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const { data, error } = await supabase
      .from('subscription_tarifs')
      .select(SERVER_TARIF_SELECT)
      .eq('id', 'default')
      .maybeSingle();
    if (!error && data) {
      return res.json({
        success: true,
        tarifs: {
          populaire_mensuel: parsePositiveTarifInt((data as any).populaire_mensuel) ?? DEFAULT_SERVER_TARIFS.populaire_mensuel,
          populaire_annuel: parsePositiveTarifInt((data as any).populaire_annuel) ?? DEFAULT_SERVER_TARIFS.populaire_annuel,
          populaire_avance_mensuel:
            parsePositiveTarifInt((data as any).populaire_avance_mensuel) ?? DEFAULT_SERVER_TARIFS.populaire_avance_mensuel,
          populaire_avance_annuel:
            parsePositiveTarifInt((data as any).populaire_avance_annuel) ?? DEFAULT_SERVER_TARIFS.populaire_avance_annuel,
          pro_mensuel: parsePositiveTarifInt((data as any).pro_mensuel) ?? DEFAULT_SERVER_TARIFS.pro_mensuel,
          pro_annuel: parsePositiveTarifInt((data as any).pro_annuel) ?? DEFAULT_SERVER_TARIFS.pro_annuel,
          updated_at: (data as any).updated_at || memoryServerTarifs.updated_at,
        },
      });
    }
  } catch {}
  return res.json({ success: true, tarifs: memoryServerTarifs });
});

app.put('/api/admin/tarifs', requireAdminAuth, async (req: Request, res: Response) => {
  const body = req.body || {};
  const keys = [
    'populaire_mensuel',
    'populaire_annuel',
    'populaire_avance_mensuel',
    'populaire_avance_annuel',
    'pro_mensuel',
    'pro_annuel',
  ] as const;
  const nextTarifs: Record<string, any> = {
    id: 'default',
    updated_at: new Date().toISOString(),
    updated_by: (process.env.SUPER_ADMIN_EMAIL || 'super_admin').trim().toLowerCase(),
  };

  for (const key of keys) {
    const parsed = parsePositiveTarifInt(body[key]);
    if (parsed === null) {
      return res.status(400).json({
        success: false,
        error: `Tarif invalide pour "${key}". Veuillez saisir un montant positif.`,
      });
    }
    nextTarifs[key] = parsed;
  }

  memoryServerTarifs = {
    populaire_mensuel: nextTarifs.populaire_mensuel,
    populaire_annuel: nextTarifs.populaire_annuel,
    populaire_avance_mensuel: nextTarifs.populaire_avance_mensuel,
    populaire_avance_annuel: nextTarifs.populaire_avance_annuel,
    pro_mensuel: nextTarifs.pro_mensuel,
    pro_annuel: nextTarifs.pro_annuel,
    updated_at: nextTarifs.updated_at,
  };

  try {
    const hasServiceRole = Boolean((process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim());
    if (hasServiceRole) {
      const { data, error } = await supabase
        .from('subscription_tarifs')
        .upsert(nextTarifs, { onConflict: 'id' })
        .select(SERVER_TARIF_SELECT)
        .single();
      if (!error && data) {
        return res.json({ success: true, message: 'Tarifs mis à jour.', tarifs: data });
      }
      console.warn('[API Admin Tarifs] Persist fallback mémoire:', error?.message);
    }
  } catch (err: any) {
    console.warn('[API Admin Tarifs] Erreur DB:', err?.message || err);
  }

  return res.json({ success: true, message: 'Tarifs mis à jour.', tarifs: memoryServerTarifs });
});

app.get('/api/admin/2fa', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const adminEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();
    const status = await getAdmin2faStatus(adminEmail);
    return res.json({ success: true, ...status });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err?.message || 'Erreur statut 2FA' });
  }
});

app.post('/api/admin/2fa', async (req: Request, res: Response) => {
  try {
    const { action, tempToken, code, useBackupCode, password } = req.body || {};
    const expectedEmail = (process.env.SUPER_ADMIN_EMAIL || '').trim().toLowerCase();

    if (action === 'verify-login') {
      const pending = tempToken ? pending2faSessions.get(String(tempToken).trim()) : undefined;
      if (!pending || Date.now() > pending.expiresAt) {
        if (tempToken) pending2faSessions.delete(String(tempToken).trim());
        return res.status(401).json({
          success: false,
          error: 'Session de vérification 2FA expirée. Veuillez vous reconnecter.',
        });
      }

      const clientIp = extractClientIp(req);
      const cleanEmail = pending.email || expectedEmail;

      try {
        const lockCheck = await checkSuperAdminLockStatus(cleanEmail, clientIp);
        if (lockCheck.locked) {
          res.setHeader('Retry-After', String(lockCheck.remainingSeconds));
          return res.status(429).json({
            success: false,
            locked: true,
            lockedUntil: lockCheck.lockedUntil,
            remainingSeconds: lockCheck.remainingSeconds,
            remainingMinutes: lockCheck.remainingMinutes,
            error: lockCheck.message,
          });
        }
      } catch {}

      const result = await verifyAdmin2faChallenge(cleanEmail, String(code || ''), Boolean(useBackupCode));
      if (result.valid) {
        pending2faSessions.delete(pending.token);
        try {
          await resetSuperAdminAttempts(cleanEmail, clientIp);
        } catch {}

        const token = 'admin_sec_' + crypto.randomBytes(32).toString('hex');
        const now = Date.now();
        adminSessions.set(token, {
          token,
          email: cleanEmail,
          createdAt: now,
          expiresAt: now + 8 * 60 * 60 * 1000,
        });
        return res.json({
          success: true,
          token,
          usedBackupCode: result.usedBackupCode,
          backupCodesRemaining: result.backupCodesRemaining,
        });
      }

      try {
        const failRes = await recordSuperAdminFailedAttempt(cleanEmail, clientIp);
        if (failRes.locked) {
          res.setHeader('Retry-After', String(failRes.remainingSeconds));
          return res.status(429).json({
            success: false,
            locked: true,
            lockedUntil: failRes.lockedUntil,
            remainingSeconds: failRes.remainingSeconds,
            remainingMinutes: failRes.remainingMinutes,
            attemptsLeft: 0,
            error: failRes.message,
          });
        }
        return res.status(401).json({
          success: false,
          locked: false,
          attemptsLeft: failRes.attemptsLeft,
          error: failRes.message.replace('Mot de passe incorrect.', 'Code invalide.'),
        });
      } catch {
        return res.status(401).json({ success: false, error: 'Code de vérification invalide.' });
      }
    }

    // Actions protégées par session Super Admin complète
    const authHeader = req.headers['authorization'];
    const token = (authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : (req.headers['x-admin-token'] as string))?.trim();
    const session = token ? adminSessions.get(token) : undefined;
    if (!session || Date.now() > session.expiresAt) {
      return res.status(401).json({ success: false, error: 'Authentification Super Admin requise' });
    }
    const adminEmail = session.email || expectedEmail;

    if (action === 'setup') {
      const setup = await setupAdmin2fa(adminEmail);
      return res.json({ success: true, ...setup });
    }
    if (action === 'enable') {
      const enabled = await enableAdmin2fa(adminEmail, String(code || ''));
      return res.json({ success: true, ...enabled });
    }
    if (action === 'disable') {
      const expectedPassword = process.env.SUPER_ADMIN_PASSWORD || '';
      if (!safeStringCompare(String(password || ''), expectedPassword)) {
        return res.status(401).json({ success: false, error: 'Mot de passe Super Admin incorrect.' });
      }
      const disabled = await disableAdmin2fa(adminEmail, String(code || ''));
      return res.json({ success: true, ...disabled });
    }

    return res.status(400).json({ success: false, error: 'Action 2FA inconnue' });
  } catch (err: any) {
    return res.status(400).json({ success: false, error: err?.message || 'Erreur 2FA' });
  }
});

// ==============================================================================
// VALIDATION STRICTE DES DONNÉES CÔTÉ SERVEUR (ZOD)
// ==============================================================================
app.post('/api/validate/product', (req: Request, res: Response) => {
  const parsed = ProductSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      errors: parsed.error.issues.map((e: any) => `${e.path.join('.')}: ${e.message}`),
    });
  }
  return res.json({ success: true, data: parsed.data });
});

app.post('/api/validate/sale', (req: Request, res: Response) => {
  const parsed = SaleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      errors: parsed.error.issues.map((e: any) => `${e.path.join('.')}: ${e.message}`),
    });
  }
  return res.json({ success: true, data: parsed.data });
});

app.post('/api/validate/employee', (req: Request, res: Response) => {
  const parsed = EmployeeSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({
      success: false,
      errors: parsed.error.issues.map((e: any) => `${e.path.join('.')}: ${e.message}`),
    });
  }
  return res.json({ success: true, data: parsed.data });
});

// ==============================================================================
// GESTION SÉCURISÉE DES BOUTIQUES (ADMIN UNIQUEMENT - IDOR BLOQUÉ)
// ==============================================================================
app.get('/api/admin/boutiques', requireAdminAuth, async (_req: Request, res: Response) => {
  try {
    const { data: centralBoutiques } = await supabase
      .from('boutiques')
      .select('*')
      .order('created_at', { ascending: false });

    const { data: patronsData } = await supabase
      .from('patrons')
      .select('*')
      .order('created_at', { ascending: false });

    const combinedMap = new Map<string, any>();

    if (centralBoutiques) {
      for (const b of centralBoutiques) {
        const subEnd = b.subscription_end || b.subscription_end_date || b.date_fin_essai;
        const now = new Date();
        const isExp = subEnd ? new Date(subEnd) < now : false;
        const status = b.is_active === false ? 'bloque' : isExp ? 'expire' : (b.status || 'actif');

        combinedMap.set(b.id, {
          id: b.id,
          nom_personne: b.proprietaire || b.nom_patron || 'Patron',
          nom_boutique: b.nom_boutique || 'Ma Boutique',
          pin_code: b.pin_code || '----',
          quartier: b.quartier || '',
          telephone: b.telephone || '',
          whatsapp_number: b.whatsapp_number || b.telephone || '',
          status,
          is_active: b.is_active !== false,
          subscription_end: subEnd || null,
          plan: b.plan || 'essai',
          last_payment_amount: b.last_payment_amount || 0,
          created_at: b.created_at || new Date().toISOString(),
          source: 'boutiques',
        });
      }
    }

    if (patronsData) {
      for (const p of patronsData) {
        if (combinedMap.has(p.id)) continue;
        const subEnd = p.subscription_end_date || p.abonnement_expire || p.trial_end_date;
        const now = new Date();
        const isExp = subEnd ? new Date(subEnd) < now : false;
        const status = p.is_active === false ? 'bloque' : isExp ? 'expire' : (p.subscription_status || 'actif');

        combinedMap.set(p.id, {
          id: p.id,
          nom_personne: p.nom || 'Patron',
          nom_boutique: p.nom_boutique || 'Ma Boutique',
          pin_code: p.pin_code || p.code_pin || '----',
          quartier: p.quartier || '',
          telephone: p.telephone || p.phone_full || '',
          status,
          is_active: p.is_active !== false,
          subscription_end: subEnd || null,
          plan: p.subscription_status || 'essai',
          last_payment_amount: p.last_payment_amount || 0,
          created_at: p.created_at || new Date().toISOString(),
          source: 'patrons',
        });
      }
    }

    const boutiques = Array.from(combinedMap.values());
    const total_boutiques = boutiques.length;
    const actives = boutiques.filter((b) => b.is_active && b.status !== 'expire' && b.status !== 'bloque').length;
    const expirees = boutiques.filter((b) => b.status === 'expire').length;
    const revenu_total = boutiques.reduce((sum, b) => sum + (Number(b.last_payment_amount) || 0), 0);

    return res.json({
      success: true,
      stats: {
        total_boutiques,
        actives,
        expirees,
        revenu_total,
      },
      boutiques,
    });
  } catch (err: any) {
    console.error('[SUPER ADMIN] Erreur list boutiques:', err);
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/boutiques/activate', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const parsed = AdminActivateBoutiqueSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        success: false,
        error: 'Données invalides',
        details: parsed.error.issues.map((e: any) => e.message),
      });
    }

    const { boutique_id, duration_days, plan, amount } = parsed.data;
    const expiryDate = new Date(Date.now() + duration_days * 24 * 60 * 60 * 1000).toISOString();
    const normalizedPlan = plan.toLowerCase().trim();
    const isPopulaireAvancePlan =
      normalizedPlan.includes('populaire_avance') ||
      normalizedPlan.includes('avance') ||
      normalizedPlan.includes('avancé') ||
      normalizedPlan.includes('33000');
    const isProPlan =
      !isPopulaireAvancePlan &&
      (normalizedPlan === 'pro' || normalizedPlan.startsWith('pro_')) &&
      !normalizedPlan.includes('prolonge') &&
      !normalizedPlan.includes('populaire');
    const targetStatus = isProPlan ? 'pro' : isPopulaireAvancePlan ? 'populaire_avance' : 'populaire';

    const isAnnuel =
      !normalizedPlan.includes('6mois') &&
      !normalizedPlan.includes('3mois') &&
      !normalizedPlan.includes('mensuel') &&
      !normalizedPlan.includes('prolonge') &&
      (duration_days >= 360 ||
        normalizedPlan.includes('annuel') ||
        amount === 73000 ||
        amount === 90000 ||
        amount === 33000 ||
        amount === 16500);
    const nowIso = new Date().toISOString();
    const paymentId = 'pay_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);
    const subId = 'sub_' + Date.now().toString(36) + '_' + Math.random().toString(36).substring(2, 6);

    try {
      await supabase.from('payments').insert({
        id: paymentId,
        boutique_id,
        patron_id: boutique_id,
        amount,
        montant: amount,
        plan,
        status: 'completed',
        payment_method: 'admin_manual',
        created_at: nowIso,
      });
    } catch (e) {}

    try {
      await supabase.from('subscriptions').insert({
        id: subId,
        boutique_id,
        patron_id: boutique_id,
        plan,
        status: 'active',
        expires_at: expiryDate,
        subscription_end_date: expiryDate,
        created_at: nowIso,
        updated_at: nowIso,
      });
    } catch (e) {}

    try {
      await supabase
        .from('boutiques')
        .update({
          subscription_end_date: expiryDate,
          subscription_end: expiryDate,
          ...(isAnnuel ? { has_paid_annuel: true } : {}),
          plan,
          status: 'active',
          is_active: true,
          last_payment_amount: amount,
          updated_at: new Date().toISOString(),
        })
        .eq('id', boutique_id);
    } catch (e) {}

    try {
      await supabase
        .from('profiles')
        .update({
          subscription_end_date: expiryDate,
        })
        .eq('id', boutique_id);
    } catch (e) {}

    try {
      await supabase
        .from('patrons')
        .update({
          plan,
          forfait: plan,
          subscription_status: targetStatus,
          subscription_end_date: expiryDate,
          subscription_end: expiryDate,
          fin_abonnement: expiryDate,
          abonnement_expire: expiryDate,
          statut: 'ACTIF',
          prix: amount,
          is_active: true,
          last_payment_amount: amount,
        })
        .eq('id', boutique_id);
    } catch (e) {}

    try {
      await supabase.from('historique_actions').insert({
        id: `admin_act_${Date.now()}`,
        patron_id: boutique_id,
        action_type: 'super_admin_activation',
        description: `Activation Super Admin : ${plan.toUpperCase()} (${duration_days} jours, ${amount.toLocaleString('fr-FR')} F)`,
        montant: amount,
        created_at: new Date().toISOString(),
      });
    } catch (e) {}

    // Règle d'or Parrainage : Bonus +60 jours au PARRAIN SEUL (jamais le filleul : paye 11 mois / 12), 1 seule fois par patron principal, jamais btq_sub_
    if (isAnnuel && boutique_id && !boutique_id.startsWith('btq_sub_')) {
      try {
        const { data: filleulBtq } = await supabase
          .from('boutiques')
          .select('id, patron_id, referred_by, referred_by_code, referral_bonus_given')
          .eq('id', boutique_id)
          .maybeSingle();

        const isSecondaryBtq = Boolean(filleulBtq?.patron_id && filleulBtq.patron_id !== boutique_id);
        if (!isSecondaryBtq && !filleulBtq?.referral_bonus_given) {
          const { data: parrRows } = await supabase
            .from('parrainage')
            .select('id, status, mois_gagnes, date_abo_1an, parrain_id')
            .eq('filleul_id', boutique_id);

          const alreadyInParrainage =
            Array.isArray(parrRows) &&
            parrRows.some(
              (r: any) =>
                r.status === 'valide' ||
                r.status === 'paid' ||
                Number(r.mois_gagnes) > 0 ||
                Boolean(r.date_abo_1an)
            );

          const { data: refRows } = await supabase
            .from('referrals')
            .select('id, parrain_id, status, reward_given')
            .eq('filleul_id', boutique_id);

          const alreadyInReferrals =
            Array.isArray(refRows) &&
            refRows.some((r: any) => r.reward_given === true || r.status === 'paid');

          if (!alreadyInParrainage && !alreadyInReferrals) {
            let parrainId: string | null =
              (Array.isArray(refRows) && refRows[0]?.parrain_id) ||
              (Array.isArray(parrRows) && parrRows[0]?.parrain_id) ||
              null;

            if (!parrainId) {
              const refCode = (filleulBtq?.referred_by_code || filleulBtq?.referred_by || '').trim().toUpperCase();
              if (refCode) {
                const { data: pBtq } = await supabase
                  .from('boutiques')
                  .select('id, patron_id')
                  .or(`referral_code.eq.${refCode},code_parrainage.eq.${refCode}`)
                  .limit(1)
                  .maybeSingle();
                if (pBtq?.id) parrainId = pBtq.patron_id && pBtq.patron_id !== pBtq.id ? pBtq.patron_id : pBtq.id;
              }
            }

            if (parrainId && parrainId !== boutique_id) {
              const rewardNowIso = new Date().toISOString();
              if (Array.isArray(refRows) && refRows[0]?.id) {
                await supabase
                  .from('referrals')
                  .update({ status: 'paid', reward_given: true, reward_date: rewardNowIso, filleul_plan: plan })
                  .eq('id', refRows[0].id);
              }
              if (Array.isArray(parrRows) && parrRows[0]?.id) {
                await supabase
                  .from('parrainage')
                  .update({ status: 'valide', mois_gagnes: 2, date_abo_1an: rewardNowIso })
                  .eq('id', parrRows[0].id);
              }

              // Extension +60 jours pour le PARRAIN SEUL (jamais le filleul), EN CONSERVANT SON PLAN ACTUEL
              const [{ data: parrainBtq }, { data: parrainPat }] = await Promise.all([
                supabase
                  .from('boutiques')
                  .select('subscription_end, subscription_end_date, plan, last_payment_amount')
                  .eq('id', parrainId)
                  .maybeSingle(),
                supabase
                  .from('patrons')
                  .select('subscription_end, subscription_end_date, fin_abonnement, abonnement_expire, plan, forfait, subscription_status, last_payment_amount')
                  .eq('id', parrainId)
                  .maybeSingle(),
              ]);

              const now = new Date();
              let pBase = now;
              for (const rawEnd of [
                parrainBtq?.subscription_end_date,
                parrainBtq?.subscription_end,
                parrainPat?.subscription_end_date,
                parrainPat?.subscription_end,
                parrainPat?.fin_abonnement,
                parrainPat?.abonnement_expire,
              ]) {
                if (!rawEnd) continue;
                const d = new Date(rawEnd);
                if (!isNaN(d.getTime()) && d > pBase) pBase = d;
              }
              const pNewEnd = new Date(pBase.getTime() + 60 * 24 * 60 * 60 * 1000).toISOString();

              const planCandidates = [
                parrainBtq?.plan,
                parrainPat?.plan,
                parrainPat?.forfait,
                parrainPat?.subscription_status,
              ]
                .map((v) => (typeof v === 'string' ? v.trim() : ''))
                .filter(Boolean);
              const paidPlanCandidate = planCandidates.find((p) => {
                const low = p.toLowerCase();
                return low !== 'essai' && low !== 'trial' && low !== 'expired';
              });
              const pRawPlan = (paidPlanCandidate || planCandidates[0] || '').toLowerCase();
              const maxAmt = Math.max(
                Number(parrainBtq?.last_payment_amount) || 0,
                Number(parrainPat?.last_payment_amount) || 0
              );

              const isParrainPopulaireAvance =
                pRawPlan.includes('populaire_avance') ||
                pRawPlan.includes('avance') ||
                pRawPlan.includes('avancé') ||
                pRawPlan.includes('33000') ||
                (maxAmt === 33000 && !pRawPlan.includes('pro'));
              const isParrainPopulaire =
                !isParrainPopulaireAvance &&
                (pRawPlan.includes('populaire') ||
                  pRawPlan.includes('16500') ||
                  pRawPlan.includes('prolonge') ||
                  (maxAmt === 16500 && !pRawPlan.includes('pro')));
              const isParrainPro =
                !isParrainPopulaireAvance &&
                !isParrainPopulaire &&
                (pRawPlan === 'pro' ||
                  pRawPlan.startsWith('pro_') ||
                  (pRawPlan.includes('pro') && !pRawPlan.includes('prolonge')) ||
                  maxAmt >= 50000 ||
                  maxAmt === 6100);

              const preservedParrainPlan = isParrainPopulaireAvance
                ? 'populaire_avance'
                : isParrainPopulaire
                ? 'populaire'
                : isParrainPro
                ? (paidPlanCandidate && paidPlanCandidate.toLowerCase().includes('pro') ? paidPlanCandidate : 'pro')
                : 'essai';
              const preservedSubStatus = isParrainPopulaireAvance
                ? 'populaire_avance'
                : isParrainPopulaire
                ? 'populaire'
                : isParrainPro
                ? 'pro'
                : 'trial';

              await supabase
                .from('boutiques')
                .update({
                  subscription_end: pNewEnd,
                  subscription_end_date: pNewEnd,
                  plan: preservedParrainPlan,
                  is_active: true,
                  status: 'active',
                  updated_at: rewardNowIso,
                })
                .eq('id', parrainId);

              if (isParrainPro || isParrainPopulaireAvance) {
                await supabase
                  .from('boutiques')
                  .update({
                    subscription_end: pNewEnd,
                    subscription_end_date: pNewEnd,
                    plan: preservedParrainPlan,
                    is_active: true,
                    status: 'active',
                    updated_at: rewardNowIso,
                  })
                  .eq('patron_id', parrainId);
              }

              await supabase.from('profiles').update({ subscription_end_date: pNewEnd }).eq('id', parrainId);
              await supabase
                .from('patrons')
                .update({
                  subscription_end: pNewEnd,
                  subscription_end_date: pNewEnd,
                  fin_abonnement: pNewEnd,
                  abonnement_expire: pNewEnd,
                  subscription_status: preservedSubStatus,
                  plan: preservedParrainPlan,
                  forfait: preservedParrainPlan,
                  is_active: true,
                  statut: 'ACTIF',
                })
                .eq('id', parrainId);

              // Marquer le filleul sans prolonger sa date d'expiration
              await supabase
                .from('boutiques')
                .update({ has_paid_annuel: true, referral_bonus_given: true, updated_at: rewardNowIso })
                .eq('id', boutique_id);
              await supabase
                .from('patrons')
                .update({ has_paid_annuel: true, referral_bonus_given: true })
                .eq('id', boutique_id);
            }
          }
        }
      } catch (refEx) {
        console.warn('[Backend] Erreur reward referral:', refEx);
      }
    }

    return res.json({
      success: true,
      message: `Boutique activée pour ${duration_days} jours avec succès`,
      subscription_end: expiryDate,
      amount,
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/boutiques/toggle-status', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { boutique_id, is_active } = req.body || {};
    const cleanId = String(boutique_id || '').trim();
    if (!cleanId || typeof is_active !== 'boolean') {
      return res.status(400).json({ success: false, error: 'boutique_id (texte) et is_active (booléen) requis' });
    }

    const newActive = is_active;
    const nowIso = new Date().toISOString();
    const { error: btqErr } = await supabase
      .from('boutiques')
      .update({
        is_active: newActive,
        status: newActive ? 'active' : 'bloque',
        updated_at: nowIso,
      })
      .eq('id', cleanId);
    if (btqErr) {
      return res.status(500).json({ success: false, error: btqErr.message });
    }

    await supabase.from('patrons').update({ is_active: newActive }).eq('id', cleanId);

    try {
      await supabase.from('audit_logs').insert([
        {
          id: `aud_sa_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
          boutique_id: cleanId,
          patron_id: cleanId,
          employe_id: null,
          employe_nom: 'Super Admin',
          employe_role: 'super_admin',
          action: newActive ? 'boutique_debloquee' : 'boutique_bloquee',
          details: newActive
            ? `Boutique ${cleanId} débloquée par Super Admin`
            : `Boutique ${cleanId} bloquée par Super Admin`,
          created_at: nowIso,
        },
      ]);
    } catch {}

    return res.json({
      success: true,
      boutique_id: cleanId,
      is_active: newActive,
      status: newActive ? 'active' : 'bloque',
    });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/admin/boutiques/prolong', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const { boutique_id, add_days, new_end_date } = req.body || {};
    if (!boutique_id) return res.status(400).json({ error: 'boutique_id requis' });

    let newEnd = new_end_date;
    if (!newEnd) {
      const daysToAdd = Math.max(1, Math.min(parseInt(add_days, 10) || 30, 3650));
      newEnd = new Date(Date.now() + daysToAdd * 86400000).toISOString();
    }

    let preservedPlan = 'populaire';
    try {
      const { data: existingBtq } = await supabase
        .from('boutiques')
        .select('plan, last_payment_amount')
        .eq('id', boutique_id)
        .maybeSingle();
      const rawPlan = (existingBtq?.plan || '').toLowerCase().trim();
      const amt = Number(existingBtq?.last_payment_amount) || 0;
      const isExistingAvance =
        rawPlan.includes('populaire_avance') ||
        rawPlan.includes('avance') ||
        rawPlan.includes('avancé') ||
        rawPlan.includes('33000') ||
        (amt === 33000 && !rawPlan.includes('pro'));
      const isExistingPro =
        !isExistingAvance &&
        !rawPlan.includes('populaire') &&
        !rawPlan.includes('prolonge') &&
        !rawPlan.includes('16500') &&
        (rawPlan === 'pro' || rawPlan.startsWith('pro_') || amt >= 50000 || amt === 6100);
      if (isExistingAvance) {
        preservedPlan = 'populaire_avance';
      } else if (isExistingPro) {
        preservedPlan = existingBtq?.plan || 'pro';
      }
    } catch {}
    const preservedStatus = preservedPlan.toLowerCase().includes('avance')
      ? 'populaire_avance'
      : preservedPlan.toLowerCase().startsWith('pro')
      ? 'pro'
      : 'populaire';

    try {
      await supabase
        .from('boutiques')
        .update({
          plan: preservedPlan,
          subscription_end: newEnd,
          subscription_end_date: newEnd,
          is_active: true,
          status: 'active',
          updated_at: new Date().toISOString(),
        })
        .eq('id', boutique_id);
    } catch {}

    try {
      await supabase.from('patrons').update({
        fin_abonnement: newEnd,
        statut: 'ACTIF',
        plan: preservedPlan,
        forfait: preservedPlan,
        subscription_status: preservedStatus,
        subscription_end_date: newEnd,
        abonnement_expire: newEnd,
        is_active: true,
      }).eq('id', boutique_id);
    } catch {}

    return res.json({ success: true, subscription_end: newEnd });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.delete('/api/admin/boutiques/:id', requireAdminAuth, async (req: Request, res: Response) => {
  try {
    const id = req.params.id;
    if (!id || typeof id !== 'string') return res.status(400).json({ error: 'ID invalide' });

    await supabase.from('boutiques').delete().eq('id', id);
    await supabase.from('patrons').delete().eq('id', id);
    return res.json({ success: true });
  } catch (err: any) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==============================================================================
// 5. ROUTES TWA / PWA & INTÉGRATION VITE + DÉMARRAGE DU SERVEUR
// ==============================================================================
app.get('/.well-known/assetlinks.json', (_req: Request, res: Response) => {
  const candidates = [
    path.resolve(__dirname, 'public', '.well-known', 'assetlinks.json'),
    path.resolve(__dirname, 'dist', '.well-known', 'assetlinks.json'),
  ];
  const filePath = candidates.find((p) => fs.existsSync(p));
  if (!filePath) {
    return res.status(404).json({ error: 'assetlinks.json not found' });
  }
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  return res.sendFile(filePath);
});

async function startServer() {
  const isDev = process.env.NODE_ENV !== 'production';

  if (isDev) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist'), { dotfiles: 'allow' }));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`🚀 EFA ACONTA Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch(console.error);
