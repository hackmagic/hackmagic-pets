import { useTranslation } from "react-i18next";
import { usePetCollection } from "../store/petCollectionStore";

export interface SkinColors {
  body: string;
  head: string;
  ear: string;
  tail: string;
  accent: string;
}

interface PetSelectorProps {
  onSelectSkin: (colors: SkinColors) => void;
}

/**
 * 多宠物切换面板 + 成长等级显示。
 */
export function PetSelector({ onSelectSkin }: PetSelectorProps) {
  const { t } = useTranslation();
  const store = usePetCollection();

  const handleSelect = (id: string) => {
    store.select(id);
    const pet = store.pets.find((p) => p.id === id);
    if (pet) onSelectSkin(pet.colors);
  };

  const active = store.pets.find((p) => p.id === store.activeId);

  return (
    <div className="pet-selector">
      <div className="pet-grid">
        {store.pets.map((pet) => (
          <div
            key={pet.id}
            className={`pet-card ${pet.id === store.activeId ? "active" : ""}`}
            onClick={() => handleSelect(pet.id)}
          >
            <div className="pet-emoji" style={{ background: pet.colors.body }}>
              {pet.emoji}
            </div>
            <div className="pet-name">{pet.name}</div>
            <div className="pet-level">Lv.{pet.level}</div>
            <div className="pet-trust-bar">
              <div
                className="pet-trust-fill"
                style={{ width: `${pet.trust}%` }}
              />
            </div>
          </div>
        ))}
      </div>
      {active && (
        <div className="pet-growth">
          <span>{t("pet.growth")}：</span>
          <span className="growth-text">
            Lv.{active.level} · {t("pet.level")} {Math.round(active.trust)}%
          </span>
        </div>
      )}
    </div>
  );
}
