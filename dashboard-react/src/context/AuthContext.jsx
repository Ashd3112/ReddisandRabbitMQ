import React, { createContext, useContext, useState, useEffect } from 'react';

const AuthContext = createContext(null);

const PREDEFINED_USERS = [
  { username: 'admin', role: 'Admin', name: 'Alisha (System Admin)' },
  { username: 'manager', role: 'Manager', name: 'Bob (Inventory Manager)' },
  { username: 'staff', role: 'Staff', name: 'Chris (Operations Staff)' }
];

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(() => {
    const saved = localStorage.getItem('auth_user');
    return saved ? JSON.parse(saved) : PREDEFINED_USERS[0]; // Default to admin for convenient demoing
  });

  const login = (username) => {
    const found = PREDEFINED_USERS.find(u => u.username.toLowerCase() === username.toLowerCase());
    if (found) {
      setUser(found);
      localStorage.setItem('auth_user', JSON.stringify(found));
      return true;
    }
    return false;
  };

  const logout = () => {
    setUser(null);
    localStorage.removeItem('auth_user');
  };

  const hasRole = (allowedRoles) => {
    if (!user) return false;
    return allowedRoles.map(r => r.toLowerCase()).includes(user.role.toLowerCase());
  };

  return (
    <AuthContext.Provider value={{ user, login, logout, hasRole, allUsers: PREDEFINED_USERS }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
