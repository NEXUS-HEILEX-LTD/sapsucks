'use client';

import { useRouter } from 'next/navigation';
import { trpc } from '@/lib/trpc/client';
import { useAuth } from '@/hooks/useAuth';

export default function DashboardPage() {
  const router = useRouter();
  const { user, clearAuth, isAuthenticated } = useAuth();
  const meQuery = trpc.auth.me.useQuery(undefined, {
    enabled: isAuthenticated,
    retry: false,
  });

  const logoutMutation = trpc.auth.logoutAll.useMutation({
    onSuccess: () => {
      clearAuth();
      router.push('/login');
    },
  });

  const handleLogout = () => {
    logoutMutation.mutate();
  };

  if (!isAuthenticated) {
    return (
      <div className="min-h-screen bg-gray-900 flex items-center justify-center">
        <div className="text-white text-center">
          <p className="text-xl mb-4">Please sign in to access the dashboard</p>
          <button
            onClick={() => router.push('/login')}
            className="px-6 py-2 bg-blue-600 rounded hover:bg-blue-700"
          >
            Go to Login
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-900 text-white">
      <nav className="border-b border-gray-700 p-4">
        <div className="mx-auto max-w-6xl flex justify-between items-center">
          <h1 className="text-2xl font-bold">SAPSucks</h1>
          <div className="flex items-center gap-4">
            <span className="text-gray-300">{user?.email}</span>
            <button
              onClick={handleLogout}
              disabled={logoutMutation.isPending}
              className="px-4 py-2 bg-red-600 rounded hover:bg-red-700 disabled:opacity-50"
            >
              {logoutMutation.isPending ? 'Logging out...' : 'Logout'}
            </button>
          </div>
        </div>
      </nav>

      <main className="mx-auto max-w-6xl p-6">
        <h2 className="text-3xl font-bold mb-8">Dashboard</h2>

        <div className="grid md:grid-cols-2 lg:grid-cols-4 gap-6 mb-8">
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-gray-400 text-sm mb-2">Total Sales</h3>
            <p className="text-3xl font-bold">$0.00</p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-gray-400 text-sm mb-2">Orders</h3>
            <p className="text-3xl font-bold">0</p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-gray-400 text-sm mb-2">Customers</h3>
            <p className="text-3xl font-bold">0</p>
          </div>
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-gray-400 text-sm mb-2">Products</h3>
            <p className="text-3xl font-bold">0</p>
          </div>
        </div>

        <div className="grid md:grid-cols-2 gap-6">
          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-4">Quick Actions</h3>
            <div className="space-y-3">
              <button className="w-full py-2 px-4 bg-blue-600 rounded hover:bg-blue-700 text-left">
                + New Sales Order
              </button>
              <button className="w-full py-2 px-4 bg-gray-700 rounded hover:bg-gray-600 text-left">
                + New Customer
              </button>
              <button className="w-full py-2 px-4 bg-gray-700 rounded hover:bg-gray-600 text-left">
                + New Product
              </button>
              <button className="w-full py-2 px-4 bg-gray-700 rounded hover:bg-gray-600 text-left">
                + New Purchase Order
              </button>
            </div>
          </div>

          <div className="bg-gray-800 p-6 rounded-lg">
            <h3 className="text-xl font-semibold mb-4">User Info</h3>
            {meQuery.isLoading ? (
              <p className="text-gray-400">Loading...</p>
            ) : meQuery.error ? (
              <p className="text-red-400">Error loading user info</p>
            ) : meQuery.data ? (
              <dl className="space-y-2">
                <div>
                  <dt className="text-gray-400 text-sm">Email</dt>
                  <dd>{meQuery.data.email}</dd>
                </div>
                <div>
                  <dt className="text-gray-400 text-sm">Role</dt>
                  <dd>{meQuery.data.role}</dd>
                </div>
                <div>
                  <dt className="text-gray-400 text-sm">Organization ID</dt>
                  <dd className="text-sm font-mono">{meQuery.data.orgId}</dd>
                </div>
              </dl>
            ) : null}
          </div>
        </div>
      </main>
    </div>
  );
}
