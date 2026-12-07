import React, { useCallback, useState } from 'react';
import { Text } from 'react-native';

import { AppScreen, Card, SectionTitle } from '@/components/AppScreen';
import { useAuth } from '@/lib/AuthContext';
import { formatLocalDate } from '@/lib/datetime';
import { useAppTheme } from '@/lib/ThemeContext';

type Insight = {
  id: number;
  source_type: string;
  title: string;
  body_text: string;
  section_label?: string;
  created_at: string;
};

export default function InsightsScreen() {
  const { data, refresh } = useAuth();
  const { colors } = useAppTheme();
  const [refreshing, setRefreshing] = useState(false);
  const insights = (data?.practice_insights ?? []) as Insight[];

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refresh();
    } finally {
      setRefreshing(false);
    }
  }, [refresh]);

  return (
    <AppScreen title="Мысли и идеи" refreshing={refreshing} onRefresh={onRefresh}>
      <SectionTitle>Избранное</SectionTitle>
      {insights.length === 0 ? (
        <Text style={{ color: colors.muted }}>
          Отметьте записи сердечком в «Достижениях» или «Твой день».
        </Text>
      ) : (
        insights.map((item) => (
          <Card key={item.id}>
            <Text style={{ color: colors.text, fontWeight: '600', marginBottom: 6 }}>
              {item.section_label || item.title}
            </Text>
            <Text style={{ color: colors.text, lineHeight: 22 }}>{item.body_text}</Text>
            <Text style={{ color: colors.muted, fontSize: 12, marginTop: 8 }}>
              {formatLocalDate(item.created_at)}
            </Text>
          </Card>
        ))
      )}
    </AppScreen>
  );
}
