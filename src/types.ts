export interface Env {
    // Hyperdrive 바인딩
    DB: Hyperdrive;
    
    // JWT 시크릿
    JWT_SECRET: string;
    GOOGLE_CLIENT_ID: string;
    GOOGLE_CLIENT_SECRET: string; // 리디렉션 방식에서는 필요
    CLIENT_URL: string;
}

// 사용자 정보 인터페이스
export interface UserInfo {
    userId: number;
    email: string;
    nickname: string;
}

// IRequest 확장 인터페이스
export interface AuthenticatedRequest {
    user: UserInfo;
    query: Record<string, string>;
    params: Record<string, string>;
    json(): Promise<any>;
    headers: Headers;
}