import { IRequest } from 'itty-router';
import jwt from '@tsndr/cloudflare-worker-jwt';
import { Env, UserInfo } from '../types';

// 인증 미들웨어 - 성공 시에도 명시적으로 처리
export const withAuth = async (request: IRequest & { user?: UserInfo }, env: Env) => {
    const authHeader = request.headers.get('Authorization');
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return new Response('Missing or invalid Authorization header', { status: 401 });
    }

    const token = authHeader.substring(7);
    
    try {
        const isValid = await jwt.verify(token, env.JWT_SECRET);

        if (!isValid) {
            return new Response('Invalid token', { status: 401 });
        }
        
        const payload = jwt.decode(token).payload as UserInfo;
        request.user = payload;
        
        // 성공 시에는 undefined 반환하여 다음 핸들러로 진행
        return;
    } catch (error) {
        console.error('JWT verification error:', error);
        return new Response('Token verification failed', { status: 401 });
    }
};