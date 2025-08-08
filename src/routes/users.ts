import { Router, IRequest } from 'itty-router';
import { Client } from 'pg';
import jwt from '@tsndr/cloudflare-worker-jwt';
import bcrypt from 'bcryptjs';
import { Env } from '../types';

const router = Router<IRequest>({ base: '/users' });
const allowedOrigins = ['https://vpoint.co.kr', 'http://localhost:3000'];

// CORS 헤더 생성 함수
const getCorsHeaders = (request: IRequest): Record<string, string> => {
  const origin = request.headers.get('Origin');
  const allowedOrigin = allowedOrigins.includes(origin || '') ? origin : 'https://vpoint.co.kr';
  
  return {
    'Access-Control-Allow-Origin': allowedOrigin || 'https://vpoint.co.kr',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  };
};

// OPTIONS 요청 처리 (preflight)
router.options('/signup', (request: IRequest) => {
  return new Response(null, {
    status: 200,
    headers: getCorsHeaders(request)
  });
});

router.options('/login', (request: IRequest) => {
  return new Response(null, {
    status: 200,
    headers: getCorsHeaders(request)
  });
});

// 회원가입
router.post('/signup', async (request: IRequest, env: Env) => {
  const corsHeaders = getCorsHeaders(request);
  
  const { email, password, nickname }: { email: string; password: string; nickname: string } = await request.json();
  
  if (!email || !password || !nickname) {
    return new Response('이메일, 비밀번호, 닉네임이 필요합니다.', { 
      status: 400,
      headers: corsHeaders
    });
  }

  const client = new Client({ connectionString: env.DB.connectionString });
  
  try {
    await client.connect();
    
    // 이메일 또는 닉네임 중복 확인
    const { rows: existingUsers } = await client.query(
      "SELECT 1 FROM users WHERE email = $1 OR nickname = $2 LIMIT 1",
      [email, nickname]
    );
    
    if (existingUsers.length > 0) {
      return new Response('이메일 또는 닉네임이 이미 사용중입니다.', { 
        status: 409,
        headers: corsHeaders
      });
    }
    
    // 비밀번호 해싱
    const hashedPassword = await bcrypt.hash(password, 10);
    
    // 사용자 정보 저장
    await client.query(
      "INSERT INTO users (email, password, nickname, point, role) VALUES ($1, $2, $3, 2, 'USER')",
      [email, hashedPassword, nickname]
    );
    
    return new Response('성공적으로 회원가입이 완료되었습니다.', { 
      status: 201,
      headers: corsHeaders
    });
  } catch (error) {
    console.error("Signup Error:", error);
    return new Response('서버 오류가 발생하였습니다', { 
      status: 500,
      headers: corsHeaders
    });
  } finally {
    if (client) await client.end();
  }
});

// 로그인
router.post('/login', async (request: IRequest, env: Env) => {
  const corsHeaders = getCorsHeaders(request);
  
  const { email, password }: { email: string; password: string } = await request.json();
  
  if (!email || !password) {
    return new Response('Email and password are required.', { 
      status: 400,
      headers: corsHeaders
    });
  }

  const client = new Client({ connectionString: env.DB.connectionString });
  
  try {
    await client.connect();
    
    // 사용자 조회
    const { rows } = await client.query("SELECT * FROM users WHERE email = $1", [email]);
    if (rows.length === 0) {
      return new Response('Invalid credentials.', { 
        status: 401,
        headers: corsHeaders
      });
    }

    const user = rows[0];
    
    // 비밀번호 검증
    const isPasswordValid = await bcrypt.compare(password, user.password);
    if (!isPasswordValid) {
      return new Response('Invalid credentials.', { 
        status: 401,
        headers: corsHeaders
      });
    }

    // JWT 생성
    const token = await jwt.sign({
      userId: user.id,
      email: user.email,
      nickname: user.nickname,
      role: user.role,
      exp: Math.floor(Date.now() / 1000) + (60 * 60 * 24) // 24시간 만료
    }, env.JWT_SECRET);

    // TokenDto 응답 반환
    const tokenDto = {
      grantType: 'Bearer',
      accessToken: token,
      email: user.email,
      nickname: user.nickname,
      point: user.point
    };

    return new Response(JSON.stringify(tokenDto), {
      headers: {
        'Content-Type': 'application/json',
        ...corsHeaders
      }
    });
  } catch (error) {
    console.error("Login Error:", error);
    return new Response('An internal server error occurred', { 
      status: 500,
      headers: corsHeaders
    });
  } finally {
    if (client) await client.end();
  }
});

export default router;