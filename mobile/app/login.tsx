import { type Href, useRouter } from 'expo-router';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { PrimaryButton } from '@/components/PrimaryButton';
import { useAuth, type AuthCredentials } from '@/lib/AuthContext';
import { api } from '@/lib/api';
import { parseOAuthCallbackUrl, startOAuthLogin } from '@/lib/oauth';
import { getOAuthMeta } from '@/lib/oauthUi';
import { normalizePhone } from '@/lib/phone';
import { useAppTheme } from '@/lib/ThemeContext';

type AuthMode = 'login' | 'register';
type AuthIdentifier = 'email' | 'phone';

function mapAuthError(msg: string | undefined): string {
  if (!msg) return 'Ошибка авторизации';
  if (msg === 'SOCIAL_LOGIN_ONLY' || msg.includes('social login')) {
    return 'Этот аккаунт привязан к Google или другой соцсети. Войдите кнопкой ниже.';
  }
  if (msg === 'Invalid credentials') {
    return 'Неверные данные. Сначала зарегистрируйтесь на вкладке «Зарегистрироваться».';
  }
  return msg;
}

export default function LoginScreen() {
  const { colors } = useAppTheme();
  const { login, register } = useAuth();
  const router = useRouter();
  const [mode, setMode] = useState<AuthMode>('login');
  const [identifier, setIdentifier] = useState<AuthIdentifier>('email');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [oauthProviders, setOauthProviders] = useState<string[]>([]);
  const [oauthBusy, setOauthBusy] = useState(false);

  useEffect(() => {
    api
      .get('/api/auth/providers')
      .then((res) => setOauthProviders(res.data.providers ?? []))
      .catch(() => setOauthProviders([]));
  }, []);

  const buildCredentials = (): AuthCredentials | null => {
    if (identifier === 'phone') {
      const normalized = normalizePhone(phone);
      if (!normalized) {
        setError('Введите корректный номер телефона');
        return null;
      }
      return { kind: 'phone', phone: normalized, password };
    }
    const em = email.trim();
    if (!em) {
      setError('Введите email');
      return null;
    }
    return { kind: 'email', email: em, password };
  };

  const submit = async () => {
    setError('');
    if (password.length < 6) {
      setError('Пароль не менее 6 символов');
      return;
    }
    const credentials = buildCredentials();
    if (!credentials) return;

    setBusy(true);
    try {
      if (mode === 'register') {
        await register(credentials);
        setMode('login');
        Alert.alert(
          'Регистрация',
          'Аккаунт создан. Войдите с тем же email или телефоном и паролем.'
        );
        return;
      }
      await login(credentials);
      router.replace('/(tabs)');
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { message?: string } } })?.response?.data?.message;
      setError(mapAuthError(msg));
    } finally {
      setBusy(false);
    }
  };

  const onOAuth = useCallback(
    async (provider: string) => {
      setError('');
      setOauthBusy(true);
      try {
        const result = await startOAuthLogin(provider);
        if (result.type === 'success' && result.url) {
          const { token, error: oauthError } = parseOAuthCallbackUrl(result.url);
          if (oauthError) {
            setError('Не удалось войти через соцсеть');
            return;
          }
          if (token) {
            router.replace(`/oauth?oauth_token=${encodeURIComponent(token)}` as Href);
            return;
          }
        }
        if (result.type === 'cancel') return;
      } catch {
        setError('Не удалось открыть вход через соцсеть');
      } finally {
        setOauthBusy(false);
      }
    },
    [router]
  );

  return (
    <SafeAreaView style={[styles.safe, { backgroundColor: colors.bg }]}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={styles.flex}>
        <ScrollView contentContainerStyle={styles.inner} keyboardShouldPersistTaps="handled">
          <Text style={[styles.brand, { color: colors.text }]}>Мой Путь</Text>
          <Text style={[styles.sub, { color: colors.muted }]}>Психологический трекер осознанности</Text>

          <View style={styles.row}>
            {(['login', 'register'] as AuthMode[]).map((m) => (
              <Pressable
                key={m}
                onPress={() => setMode(m)}
                style={[
                  styles.tab,
                  {
                    backgroundColor: mode === m ? colors.accent : colors.inputBg,
                    borderColor: colors.border,
                  },
                ]}>
                <Text style={{ color: mode === m ? '#fff' : colors.text, fontWeight: '600' }}>
                  {m === 'login' ? 'Войти' : 'Зарегистрироваться'}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.row}>
            {(['email', 'phone'] as AuthIdentifier[]).map((id) => (
              <Pressable
                key={id}
                onPress={() => setIdentifier(id)}
                style={[
                  styles.chip,
                  {
                    borderColor: identifier === id ? colors.accent : colors.border,
                    backgroundColor: identifier === id ? colors.card : colors.inputBg,
                  },
                ]}>
                <Text style={{ color: colors.text, fontSize: 13, fontWeight: '600' }}>
                  {id === 'email' ? 'Email' : 'Телефон'}
                </Text>
              </Pressable>
            ))}
          </View>

          {identifier === 'email' ? (
            <TextInput
              autoCapitalize="none"
              keyboardType="email-address"
              placeholder="maria.ivanova@gmail.com"
              placeholderTextColor={colors.muted}
              value={email}
              onChangeText={setEmail}
              style={[
                styles.input,
                { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
              ]}
            />
          ) : (
            <>
              <Text style={[styles.label, { color: colors.muted }]}>Номер телефона</Text>
              <TextInput
                keyboardType="phone-pad"
                placeholder="+7 900 123-45-67"
                placeholderTextColor={colors.muted}
                value={phone}
                onChangeText={setPhone}
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
                ]}
              />
            </>
          )}

          <Text style={[styles.label, { color: colors.muted }]}>Пароль</Text>
          <TextInput
            secureTextEntry
            placeholder="Не менее 6 символов"
            placeholderTextColor={colors.muted}
            value={password}
            onChangeText={setPassword}
            style={[
              styles.input,
              { backgroundColor: colors.inputBg, borderColor: colors.border, color: colors.text },
            ]}
          />

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <PrimaryButton
            title={mode === 'login' ? 'Войти' : 'Создать аккаунт'}
            onPress={submit}
            disabled={busy || oauthBusy || password.length < 6}
          />

          {mode === 'login' && oauthProviders.length > 0 ? (
            <View style={styles.oauthBlock}>
              <Text style={[styles.divider, { color: colors.muted }]}>или войти через</Text>
              {oauthProviders.map((provider) => {
                const meta = getOAuthMeta(provider);
                return (
                  <Pressable
                    key={provider}
                    disabled={oauthBusy || busy}
                    onPress={() => onOAuth(provider)}
                    style={[
                      styles.oauthBtn,
                      { borderColor: colors.border, backgroundColor: colors.card },
                    ]}>
                    <View style={[styles.oauthIcon, { backgroundColor: colors.inputBg }]}>
                      <Text style={{ fontWeight: '700', color: colors.accent }}>{meta.icon}</Text>
                    </View>
                    <Text style={{ color: colors.text, fontWeight: '600' }}>{meta.label}</Text>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1 },
  flex: { flex: 1 },
  inner: { padding: 24, paddingBottom: 40, gap: 10 },
  brand: { fontSize: 28, fontWeight: '800', textAlign: 'center' },
  sub: { fontSize: 14, textAlign: 'center', marginBottom: 8 },
  row: { flexDirection: 'row', gap: 8, marginBottom: 4 },
  tab: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  chip: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 8,
    alignItems: 'center',
  },
  label: { fontSize: 13, marginTop: 4 },
  input: {
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: 16,
    paddingVertical: 14,
    fontSize: 16,
  },
  error: { color: '#c44', textAlign: 'center' },
  oauthBlock: { marginTop: 8, gap: 8 },
  divider: { textAlign: 'center', fontSize: 12, marginVertical: 4 },
  oauthBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
  },
  oauthIcon: {
    width: 32,
    height: 32,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
