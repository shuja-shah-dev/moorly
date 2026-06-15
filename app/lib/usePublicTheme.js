'use client';
import { useEffect } from 'react';

// Public pages follow the light reference screen and ignore the admin's saved theme.
export default function usePublicTheme() {
  useEffect(() => { document.body.classList.add('light'); return () => document.body.classList.remove('light'); }, []);
}
