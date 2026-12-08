import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { AlertCircle, Key, RefreshCw, Shield } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLanguage } from '../context/LanguageContext';
import { getLandingRoute } from '../lib/navigation';

export default function StaffLogin() {
    const { login, isAuthenticated, user } = useAuth();
    const { isRTL } = useLanguage();
    const navigate = useNavigate();

    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [isLoggingIn, setIsLoggingIn] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (isAuthenticated && user) {
            navigate(getLandingRoute(user), { replace: true });
        }
    }, [isAuthenticated, user, navigate]);

    const handleSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setIsLoggingIn(true);

        const { success, error: loginError } = await login(username, password);
        if (!success) {
            setError(loginError || 'اسم المستخدم أو كلمة المرور غير صحيحة');
            setIsLoggingIn(false);
        }
    };

    return (
        <div className="min-h-screen bg-slate-900 flex items-center justify-center p-4 relative overflow-hidden" dir={isRTL ? 'rtl' : 'ltr'}>
            <div className="absolute top-1/4 -start-20 w-96 h-96 bg-blue-600/20 rounded-full blur-3xl pointer-events-none" />
            <div className="absolute bottom-1/4 -end-20 w-96 h-96 bg-indigo-600/20 rounded-full blur-3xl pointer-events-none" />

            <div className="bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800 rounded-3xl shadow-2xl w-full max-w-md overflow-hidden relative z-10">
                <div className="bg-gradient-to-b from-slate-50 to-white dark:from-slate-850 dark:to-slate-900 px-8 pt-8 pb-6 text-center border-b border-slate-100 dark:border-slate-800">
                    <img
                        src="/orca-logo.png"
                        alt="Orca Dental Lab"
                        className="w-16 h-16 mx-auto mb-3 rounded-2xl shadow-md border border-slate-100 dark:border-slate-700 object-cover"
                    />
                    <h1 className="text-2xl font-black text-slate-900 dark:text-white tracking-tight font-sans">Orca Dental Lab</h1>
                    <p className="text-slate-500 dark:text-slate-400 text-xs font-medium mt-1 flex items-center justify-center gap-1.5">
                        <Shield size={14} />
                        <span>بوابة موظفي المعمل</span>
                    </p>
                </div>

                <form onSubmit={handleSubmit} className="p-6 sm:p-8 space-y-4">
                    {error && (
                        <div className="p-3.5 bg-red-50 dark:bg-red-950/40 text-red-600 dark:text-red-400 text-xs font-semibold rounded-xl border border-red-200 dark:border-red-900/50 flex items-start gap-2">
                            <AlertCircle size={16} className="shrink-0 mt-0.5" />
                            <span>{error}</span>
                        </div>
                    )}

                    <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5" htmlFor="staff-username">
                            اسم المستخدم
                        </label>
                        <input
                            type="text"
                            required
                            className="w-full p-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all dark:text-white text-sm"
                            id="staff-username"
                            dir="ltr"
                            value={username}
                            onChange={(e) => setUsername(e.target.value)}
                            placeholder="username"
                        />
                    </div>

                    <div>
                        <label className="block text-xs font-bold text-slate-700 dark:text-slate-300 mb-1.5" htmlFor="staff-password">
                            كلمة المرور
                        </label>
                        <input
                            type="password"
                            required
                            className="w-full p-3 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl focus:ring-2 focus:ring-blue-500 outline-none transition-all dark:text-white text-sm"
                            id="staff-password"
                            value={password}
                            onChange={(e) => setPassword(e.target.value)}
                            placeholder="••••••••"
                        />
                    </div>

                    <button
                        type="submit"
                        disabled={isLoggingIn}
                        className="w-full py-3.5 bg-slate-800 dark:bg-slate-700 text-white font-bold rounded-xl hover:bg-slate-900 dark:hover:bg-slate-600 transition-colors shadow-md disabled:opacity-50 flex justify-center items-center gap-2 cursor-pointer mt-2"
                    >
                        {isLoggingIn ? (
                            <>
                                <RefreshCw size={18} className="animate-spin" />
                                <span>جاري التحقق...</span>
                            </>
                        ) : (
                            <>
                                <Key size={18} />
                                <span>تسجيل الدخول</span>
                            </>
                        )}
                    </button>
                </form>
            </div>
        </div>
    );
}
