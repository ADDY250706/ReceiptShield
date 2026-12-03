import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

export default function ProtectedRoute({ children }) {
  const { user, initializing } = useAuth();
  const location = useLocation();

  if (initializing) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center p-6">
        <div className="rs-card w-full max-w-[420px] p-8 space-y-4">
          <div className="h-5 w-36 rounded-full bg-soft animate-pulse" />
          <div className="h-4 w-full rounded-full bg-soft animate-pulse" />
          <div className="h-4 w-2/3 rounded-full bg-soft animate-pulse" />
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return children;
}
