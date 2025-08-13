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

// 구글 사용자 정보 타입
interface GoogleUserInfo {
  id: string;
  email: string;
  name: string;
  picture: string;
}

// 구글 토큰 정보 타입
interface GoogleTokenInfo {
  aud: string;
  exp: number;
  sub: string;
  email: string;
  name: string;
  picture: string;
  email_verified: boolean;
  iss: string;
  iat: number;
}

// 구글 ID 토큰 검증 및 사용자 정보 가져오기
const verifyGoogleIdToken = async (idToken: string, env: Env): Promise<GoogleUserInfo | null> => {
  try {
    // Google의 공개 키로 JWT 토큰 검증
    const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${idToken}`);
    
    if (!response.ok) {
      return null;
    }

    const tokenInfo: GoogleTokenInfo = await response.json();
    
    // 필수 필드 존재 여부 확인
    if (!tokenInfo.aud || !tokenInfo.sub || !tokenInfo.email || !tokenInfo.name) {
      console.error('Missing required fields in token');
      return null;
    }
    
    // 클라이언트 ID 검증 (aud 필드가 우리 클라이언트 ID와 일치하는지)
    if (tokenInfo.aud !== env.GOOGLE_CLIENT_ID) {
      console.error('Invalid audience');
      return null;
    }

    // 토큰이 만료되지 않았는지 확인
    if (tokenInfo.exp < Math.floor(Date.now() / 1000)) {
      console.error('Token expired');
      return null;
    }

    // 이메일이 검증되었는지 확인
    if (!tokenInfo.email_verified) {
      console.error('Email not verified');
      return null;
    }

    return {
      id: tokenInfo.sub,
      email: tokenInfo.email,
      name: tokenInfo.name,
      picture: tokenInfo.picture || '' // picture는 선택적일 수 있음
    };
  } catch (error) {
    console.error('Google token verification error:', error);
    return null;
  }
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

router.options('/google-auth', (request: IRequest) => {
  return new Response(null, {
    status: 200,
    headers: getCorsHeaders(request)
  });
});

// 일반 회원가입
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
      "INSERT INTO users (email, password, nickname, point, role, provider) VALUES ($1, $2, $3, 2, 'USER', 'local')",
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

// 일반 로그인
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
    
    // 사용자 조회 (일반 로그인 사용자만)
    const { rows } = await client.query("SELECT * FROM users WHERE email = $1 AND provider = 'local'", [email]);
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

// 구글 OAuth 로그인/회원가입
router.post('/google-auth', async (request: IRequest, env: Env) => {
  const corsHeaders = getCorsHeaders(request);
  
  const { idToken }: { idToken: string } = await request.json();
  
  if (!idToken) {
    return new Response('ID token is required.', { 
      status: 400,
      headers: corsHeaders
    });
  }

  // 구글 ID 토큰 검증 및 사용자 정보 가져오기
  const googleUser = await verifyGoogleIdToken(idToken, env);
  if (!googleUser) {
    return new Response('Invalid Google ID token.', { 
      status: 401,
      headers: corsHeaders
    });
  }

  const client = new Client({ connectionString: env.DB.connectionString });
  
  try {
    await client.connect();
    
    // 기존 사용자 확인 (구글 OAuth 사용자)
    const { rows: existingUsers } = await client.query(
      "SELECT * FROM users WHERE email = $1 AND provider = 'google'",
      [googleUser.email]
    );
    
    let user;
    
    if (existingUsers.length > 0) {
      // 기존 사용자 로그인
      user = existingUsers[0];
      
      // 사용자 정보 업데이트 (프로필 사진, 이름 등이 변경될 수 있음)
      await client.query(
        "UPDATE users SET nickname = $1, profile_image = $2, updated_at = NOW() WHERE id = $3",
        [googleUser.name, googleUser.picture, user.id]
      );
      
      // 업데이트된 정보로 다시 조회
      const { rows: updatedUsers } = await client.query(
        "SELECT * FROM users WHERE id = $1",
        [user.id]
      );
      user = updatedUsers[0];
    } else {
      // 이메일이 이미 일반 계정으로 존재하는지 확인
      const { rows: localUsers } = await client.query(
        "SELECT 1 FROM users WHERE email = $1 AND provider = 'local'",
        [googleUser.email]
      );
      
      if (localUsers.length > 0) {
        return new Response('이 이메일로 이미 가입된 계정이 있습니다. 일반 로그인을 사용해주세요.', { 
          status: 409,
          headers: corsHeaders
        });
      }
      
      // 닉네임 중복 확인 및 고유 닉네임 생성
      let nickname = googleUser.name;
      let nicknameExists = true;
      let counter = 0;
      
      while (nicknameExists) {
        const checkNickname = counter === 0 ? nickname : `${nickname}${counter}`;
        const { rows: nicknameCheck } = await client.query(
          "SELECT 1 FROM users WHERE nickname = $1 LIMIT 1",
          [checkNickname]
        );
        
        if (nicknameCheck.length === 0) {
          nickname = checkNickname;
          nicknameExists = false;
        } else {
          counter++;
        }
      }
      
      // 새 사용자 생성
      const { rows: newUsers } = await client.query(
        "INSERT INTO users (email, nickname, point, role, provider, google_id, profile_image) VALUES ($1, $2, 2, 'USER', 'google', $3, $4) RETURNING *",
        [googleUser.email, nickname, googleUser.id, googleUser.picture]
      );
      
      user = newUsers[0];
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
      point: user.point,
      profileImage: user.profile_image
    };

    return new Response(JSON.stringify(tokenDto), {
      headers: {
        'Content-Type': 'application/json',
        ...corsHeaders
      }
    });
  } catch (error) {
    console.error("Google Auth Error:", error);
    return new Response('An internal server error occurred', { 
      status: 500,
      headers: corsHeaders
    });
  } finally {
    if (client) await client.end();
  }
});

export default router;