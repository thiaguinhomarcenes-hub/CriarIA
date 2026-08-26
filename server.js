const express = require('express');
const cors = require('cors');
require('dotenv').config();
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const axios = require('axios');
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);

const app = express();

// Middleware
app.use(express.json());
app.use(cors());

// Simulated database
const users = {};
const roteiros = {};

const JWT_SECRET = process.env.JWT_SECRET || 'your-secret-key-change-in-production';

// AUTH ROUTES
app.post('/api/auth/signup', async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password) {
      return res.status(400).json({ message: 'Nome, email e senha são obrigatórios' });
    }
    if (users[email]) {
      return res.status(400).json({ message: 'Email já cadastrado' });
    }
    const hashedPassword = await bcrypt.hash(password, 10);
    users[email] = {
      name,
      email,
      password: hashedPassword,
      plan: 'Profissional',
      createdAt: new Date()
    };
    const token = jwt.sign({ email }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { name, email, plan: 'Profissional' } });
  } catch (error) {
    console.error('Signup error:', error);
    res.status(500).json({ message: 'Erro ao criar conta' });
  }
});

app.post('/api/auth/login', async (req, res) => {
  try {
    const { email, password } = req.body;
    if (!email || !password) {
      return res.status(400).json({ message: 'Email e senha são obrigatórios' });
    }
    const user = users[email];
    if (!user) {
      return res.status(401).json({ message: 'Email ou senha inválidos' });
    }
    const passwordMatch = await bcrypt.compare(password, user.password);
    if (!passwordMatch) {
      return res.status(401).json({ message: 'Email ou senha inválidos' });
    }
    const token = jwt.sign({ email }, JWT_SECRET, { expiresIn: '30d' });
    res.json({ token, user: { name: user.name, email, plan: user.plan } });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Erro ao fazer login' });
  }
});

const authenticate = (req, res, next) => {
  const token = req.headers.authorization?.split(' ')[1];
  if (!token) {
    return res.status(401).json({ message: 'Token não fornecido' });
  }
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (error) {
    res.status(401).json({ message: 'Token inválido' });
  }
};

app.get('/api/user/profile', authenticate, (req, res) => {
  try {
    const user = users[req.user.email];
    if (!user) {
      return res.status(404).json({ message: 'Usuário não encontrado' });
    }
    const userRoteiros = Object.values(roteiros).filter(r => r.userEmail === req.user.email);
    res.json({
      name: user.name,
      email: user.email,
      plan: user.plan,
      roteirosCount: userRoteiros.length,
      createdAt: user.createdAt
    });
  } catch (error) {
    console.error('Profile error:', error);
    res.status(500).json({ message: 'Erro ao carregar perfil' });
  }
});

app.post('/api/roteiros/gerar', authenticate, async (req, res) => {
  try {
    const { tema, tom } = req.body;
    if (!tema) {
      return res.status(400).json({ message: 'Tema é obrigatório' });
    }

    let roteiro = '';
    try {
      const claudeResponse = await axios.post(
        'https://api.anthropic.com/v1/messages',
        {
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 1024,
          messages: [
            {
              role: 'user',
              content: `Gere um roteiro para um vídeo sobre: "${tema}". Tom: ${tom}. Máximo 300 palavras.`
            }
          ]
        },
        {
          headers: {
            'x-api-key': process.env.CLAUDE_API_KEY,
            'anthropic-version': '2023-06-01',
            'content-type': 'application/json'
          }
        }
      );
      roteiro = claudeResponse.data.content[0].text;
    } catch (claudeError) {
      roteiro = `Roteiro sobre ${tema}: ${tom === 'profissional' ? 'Profissional' : 'Casual'}`;
    }

    let imagemUrl = 'https://via.placeholder.com/800x600?text=CriarIA+Image';
    try {
      const dalleResponse = await axios.post(
        'https://api.openai.com/v1/images/generations',
        {
          model: 'dall-e-3',
          prompt: `Create a professional image for: ${tema}`,
          n: 1,
          size: '1024x1024'
        },
        {
          headers: {
            'Authorization': `Bearer ${process.env.OPENAI_API_KEY}`
          }
        }
      );
      imagemUrl = dalleResponse.data.data[0].url;
    } catch (dalleError) {
      console.error('DALL-E error:', dalleError.message);
    }

    const roteirosId = Date.now().toString();
    roteiros[roteirosId] = {
      id: roteirosId,
      userEmail: req.user.email,
      tema,
      tom,
      roteiro,
      imagemUrl,
      created_at: new Date()
    };

    res.json({
      id: roteirosId,
      roteiro,
      imagem_url: imagemUrl,
      tema,
      tom
    });
  } catch (error) {
    console.error('Generate error:', error);
    res.status(500).json({ message: 'Erro ao gerar roteiro', error: error.message });
  }
});

app.get('/api/roteiros', authenticate, (req, res) => {
  try {
    const userRoteiros = Object.values(roteiros)
      .filter(r => r.userEmail === req.user.email)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
    res.json(userRoteiros);
  } catch (error) {
    console.error('Get roteiros error:', error);
    res.status(500).json({ message: 'Erro ao carregar roteiros' });
  }
});

app.post('/api/payment/create-intent', authenticate, async (req, res) => {
  try {
    const { planId } = req.body;
    const amounts = {
      iniciante: 6700,
      profissional: 13400,
      agencia: 29900
    };
    const amount = amounts[planId] || amounts.profissional;
    const paymentIntent = await stripe.paymentIntents.create({
      amount,
      currency: 'brl',
      metadata: {
        email: req.user.email,
        plan: planId
      }
    });
    res.json({ clientSecret: paymentIntent.client_secret });
  } catch (error) {
    console.error('Payment error:', error);
    res.status(500).json({ message: 'Erro ao processar pagamento' });
  }
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', message: 'Backend CriarIA está rodando!' });
});

app.use((err, req, res, next) => {
  console.error('Error:', err);
  res.status(500).json({ message: 'Erro interno do servidor' });
});

const PORT = process.env.PORT || 8000;
app.listen(PORT, () => {
  console.log(`🚀 CriarIA Backend rodando na porta ${PORT}`);
  console.log(`📡 Health check: http://localhost:${PORT}/api/health`);
});
