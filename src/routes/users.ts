import { Router, IRequest } from 'itty-router';
import { Client } from 'pg';
import jwt from '@tsndr/cloudflare-worker-jwt';
import bcrypt from 'bcryptjs';
import { withAuth } from '../middleware/auth';
import { Env } from '../types';

const router = Router<IRequest>({ base: '/users' });

// 회원가입 - 경로에서 /users 제거
router.post('/signup', async (request: IRequest, env: Env) => {
    const { email, password, nickname }: { email: string; password: string; nickname: string } = await request.json();
    
    if (!email || !password || !nickname) {
        return new Response('Email, password, and nickname are required.', { status: 400 });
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
            return new Response('Email or nickname already in use.', { status: 409 });
        }
        
        // 비밀번호 해싱
        const hashedPassword = await bcrypt.hash(password, 10);
        
        // 사용자 정보 저장
        await client.query(
            "INSERT INTO users (email, password, nickname, point, role) VALUES ($1, $2, $3, 2, 'USER')",
            [email, hashedPassword, nickname]
        );
        
        return new Response('User registered successfully.', { status: 201 });
    } catch (error) {
        console.error("Signup Error:", error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

// 로그인 - 경로에서 /users 제거
router.post('/login', async (request: IRequest, env: Env) => {
    const { email, password }: { email: string; password: string } = await request.json();
    
    if (!email || !password) {
        return new Response('Email and password are required.', { status: 400 });
    }
    
    const client = new Client({ connectionString: env.DB.connectionString });
    try {
        await client.connect();
        
        // 사용자 조회
        const { rows } = await client.query("SELECT * FROM users WHERE email = $1", [email]);
        if (rows.length === 0) {
            return new Response('Invalid credentials.', { status: 401 });
        }
        
        const user = rows[0];
        
        // 비밀번호 검증
        const isPasswordValid = await bcrypt.compare(password, user.password);
        if (!isPasswordValid) {
            return new Response('Invalid credentials.', { status: 401 });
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
            headers: { 'Content-Type': 'application/json' } 
        });
    } catch (error) {
        console.error("Login Error:", error);
        return new Response('An internal server error occurred', { status: 500 });
    } finally {
        if (client) await client.end();
    }
});

export default router;