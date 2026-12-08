import { Navigate, Outlet } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { hasCapability, isDesignerUser, isOtherEmployeeOnly, type Capability } from '../lib/userRoles';

import { getLandingRoute } from '../lib/navigation';

interface ProtectedRouteProps {
    allowedRoles?: string[];
    requiredCapability?: Capability;
    capabilityFallback?: string;
    loadingLabel?: string;
    deniedLabel?: string;
}

export default function ProtectedRoute({ allowedRoles, requiredCapability, capabilityFallback, loadingLabel, deniedLabel }: ProtectedRouteProps) {
    const { user, isAuthenticated, isLoading } = useAuth();

    if (isLoading) {
        return <div className="flex items-center justify-center h-screen">{loadingLabel ?? 'Loading...'}</div>;
    }

    if (!isAuthenticated) {
        const isDoctorRoute = (allowedRoles?.length === 1 && allowedRoles[0] === 'doctor')
            || window.location.pathname.startsWith('/doctor');
        return <Navigate to={isDoctorRoute ? '/login' : '/staff/login'} replace />;
    }

    if (requiredCapability && !hasCapability(user, requiredCapability)) {
        return <Navigate to={capabilityFallback ?? getLandingRoute(user)} replace />;
    }

    const matchesAllowedRole = !allowedRoles || !user || allowedRoles.includes(user.role) || (allowedRoles.includes('designer') && isDesignerUser(user));

    if (!matchesAllowedRole) {
        return <div className="p-8 text-center text-red-600">{deniedLabel ?? 'غير مصرح لك بدخول هذه الصفحة'}</div>;
    }

    // Restrict employee-only ('other') users to their own profile page and
    // settings only. The role exclusions live in isOtherEmployeeOnly so the
    // sidebar and this guard cannot drift apart -- they did once, and a
    // technician flagged as 'other' was bounced to a page it could not open.
    if (user && isOtherEmployeeOnly(user)) {
        const path = window.location.pathname;
        const isSelfProfile = path === `/employees/${user.id}` || path.startsWith(`/employees/${user.id}/`);
        if (!isSelfProfile && path !== '/settings') {
            return <Navigate to={`/employees/${user.id}`} replace />;
        }
    }

    return <Outlet />;
}
