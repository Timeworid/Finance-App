const jwt = require('jsonwebtoken');
const logger = require('../config/logger');
const User = require('../models/User');
const { loadFromUserDoc } = require('../crypto/userKeys');

// Algorithme imposé à la vérification : empêche toute confusion d'algorithme
const JWT_ALGORITHMS = ['HS256'];

/**
 * Vérifie le JWT (en-tête « Authorization: Bearer <token> »), vérifie que
 * l'utilisateur existe et charge sa clé de chiffrement (DEK) dans le cache,
 * nécessaire au déchiffrement de ses données pendant la requête.
 */
const authenticateToken = async (req, res, next) => {
  try {
    const authHeader = req.headers['authorization'];
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7) : null;

    if (!token) {
      return res.status(401).json({ error: 'Accès non autorisé - Token manquant' });
    }

    const decoded = jwt.verify(token, process.env.JWT_SECRET, { algorithms: JWT_ALGORITHMS });

    // Projection minimale : identifiant et clé enveloppée uniquement
    const user = await User.findById(decoded.userId).select('_id dataKey').lean();
    if (!user) {
      return res.status(401).json({ error: 'Utilisateur non trouvé' });
    }

    loadFromUserDoc(user); // désenveloppe et met en cache la DEK

    req.user = { userId: String(user._id) };
    next();
  } catch (error) {
    if (error.name === 'TokenExpiredError') {
      return res.status(401).json({ error: 'Token expiré', code: 'TOKEN_EXPIRED' });
    }
    if (error.name === 'JsonWebTokenError') {
      return res.status(401).json({ error: 'Token invalide' });
    }
    logger.error('Erreur d\'authentification', { error: error.message });
    return res.status(500).json({ error: 'Erreur lors de la vérification du token' });
  }
};

module.exports = {
  JWT_ALGORITHMS,
  authenticateToken,
};
