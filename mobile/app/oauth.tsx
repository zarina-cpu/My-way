import { useLocalSearchParams, useRouter } from 'expo-router';
import { useEffect, useState } from 'react';
import { ActivityIndicator, Text, View } from 'react-native';

import { useAuth } from '@/lib/AuthContext';
import { useAppTheme } from '@/lib/ThemeContext';

export default function OAuthScreen() {
  const params = useLocalSearchParams<{ oauth_token?: string; oauth_error?: string }>();
  const { finishOAuthLogin } = useAuth();
  const router = useRouter();
  const { colors } = useAppTheme();
  const [message, setMessage] = useState('Завершаем вход…');

  useEffect(() => {
    (async () => {
      const error = params.oauth_error;
      if (error) {
        setMessage('Не удалось войти через соцсеть');
        setTimeout(() => router.replace('/login'), 2000);
        return;
      }
      const token = params.oauth_token;
      if (!token) {
        setMessage('Токен не получен');
        setTimeout(() => router.replace('/login'), 2000);
        return;
      }
      try {
        await finishOAuthLogin(token);
        router.replace('/(tabs)');
      } catch {
        setMessage('Ошибка входа');
        setTimeout(() => router.replace('/login'), 2000);
      }
    })();
  }, [params.oauth_error, params.oauth_token, finishOAuthLogin, router]);

  return (
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', backgroundColor: colors.bg }}>
      <ActivityIndicator color={colors.accent} />
      <Text style={{ color: colors.muted, marginTop: 12 }}>{message}</Text>
    </View>
  );
}
