import React, { useCallback, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

import { AppScreen, Card, SectionTitle } from '@/components/AppScreen';
import { useAuth } from '@/lib/AuthContext';
import { api } from '@/lib/api';
import { formatLocalDate } from '@/lib/datetime';
import { useAppTheme } from '@/lib/ThemeContext';

export default function HallScreen() {
  const { data, refresh } = useAuth();
  const { colors } = useAppTheme();
  const [refreshing, setRefreshing] = useState(false);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  const achievements = (data?.achievements ?? []).filter(
    (a) => !Number((a as { hidden_from_hall?: number }).hidden_from_hall)
  );

  const toggleLike = async (id: number, liked: boolean) => {
    await api.post(`/api/achievements/${id}/like`, { liked: !liked });
    await refresh();
  };

  return (
    <AppScreen title="Достижения" refreshing={refreshing} onRefresh={onRefresh}>
      <SectionTitle>Зал славы</SectionTitle>
      {achievements.length === 0 ? (
        <Text style={{ color: colors.muted }}>Пока нет достижений — продолжайте путь!</Text>
      ) : (
        achievements.map((a) => {
          const liked = Boolean(Number(a.liked));
          return (
            <Card key={a.id}>
              <View style={styles.row}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.title, { color: colors.text }]}>{a.title}</Text>
                  <Text style={{ color: colors.muted, fontSize: 13 }}>
                    {a.type} · {formatLocalDate(a.completed_at)}
                  </Text>
                </View>
                <Pressable onPress={() => toggleLike(a.id, liked)} hitSlop={8}>
                  <Text style={{ fontSize: 22, color: liked ? colors.accent : colors.muted }}>
                    {liked ? '♥' : '♡'}
                  </Text>
                </Pressable>
              </View>
            </Card>
          );
        })
      )}
    </AppScreen>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 17, fontWeight: '600', marginBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
});